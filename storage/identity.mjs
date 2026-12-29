import { initialize } from './platform.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import {
  realpathSync,
  lstatSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  readFileSync,
} from 'node:fs'
import { registry } from './accounts.mjs'
import { transaction } from './database.mjs'

export const token = () => randomBytes(32).toString('base64url')
export const digest = (v) => createHash('sha256').update(v).digest('hex')
export function requireThat(ok, status = 403, code = 'DENIED') {
  if (!ok) throw Object.assign(Error(code), { status, code })
}
export function cleanText(v, limit = 100) {
  requireThat(
    typeof v === 'string' && v.trim() && v.length <= limit && !/[\0-\x1f]/.test(v),
    422,
    'INVALID_TEXT',
  )
  return v.trim()
}
const schema = `
CREATE TABLE people(id TEXT PRIMARY KEY,issuer TEXT,subject TEXT, UNIQUE(issuer,subject)) STRICT;
CREATE TABLE orgs(id TEXT PRIMARY KEY,name TEXT,rev INTEGER DEFAULT 1) STRICT;
CREATE TABLE members(org TEXT REFERENCES orgs,person TEXT REFERENCES people,role TEXT,active INTEGER DEFAULT 1,rev INTEGER DEFAULT 1,PRIMARY KEY(org,person)) STRICT;
CREATE TABLE sessions(id TEXT PRIMARY KEY,person TEXT REFERENCES people,issued INTEGER,last_seen INTEGER) STRICT;
CREATE TABLE spaces(id TEXT PRIMARY KEY,org TEXT REFERENCES orgs,label TEXT,epoch INTEGER DEFAULT 1,rev INTEGER DEFAULT 1) STRICT;
CREATE TABLE grants(id TEXT PRIMARY KEY,space TEXT REFERENCES spaces,person TEXT REFERENCES people,role TEXT,proposer TEXT,reviewer TEXT,status TEXT,rev INTEGER DEFAULT 1) STRICT;
CREATE UNIQUE INDEX one_grant ON grants(space,person,role) WHERE status IN ('pending','active');
CREATE TABLE invites(id TEXT PRIMARY KEY,org TEXT REFERENCES orgs,target TEXT,expires INTEGER,used INTEGER) STRICT;
CREATE TABLE transfers(id TEXT PRIMARY KEY,org TEXT,src TEXT,dst TEXT,rev INTEGER,expires INTEGER) STRICT;
CREATE TABLE events(seq INTEGER PRIMARY KEY,actor TEXT,action TEXT,subject TEXT,result TEXT,at INTEGER) STRICT;
PRAGMA user_version=1;`
export const roleCodes = ['M', 'E', 'R', 'P', 'F', 'K', 'D', 'V', 'A']
export function identity(root, { bootstrap, issuer, clock = Date.now }) {
  const base = resolve(root)
  requireThat(realpathSync(base) === base, 409, 'INVALID_ROOT')
  const rootStat = lstatSync(base)
  requireThat(
    rootStat.isDirectory() && (rootStat.mode & 0o077) === 0 && rootStat.uid === process.getuid(),
    409,
    'PRIVATE_ROOT_REQUIRED',
  )
  const vault = join(base, '.team')
  if (bootstrap) {
    requireThat(!readdirSync(base).length && bootstrap.length > 0, 409, 'FRESH_ROOT_REQUIRED')
    mkdirSync(vault, { mode: 0o700 })
    writeFileSync(join(vault, 'issuer'), issuer, { flag: 'wx', mode: 0o600 })
  }
  requireThat(
    realpathSync(vault) === vault && readFileSync(join(vault, 'issuer'), 'utf8') === issuer,
    409,
    'DEPLOYMENT_MISMATCH',
  )
  const file = (name) => {
    const path = join(vault, name)
    if (existsSync(path))
      requireThat(lstatSync(path).isFile() && lstatSync(path).nlink === 1, 409, 'INVALID_STORE')
    return path
  }
  const lease = new DatabaseSync(file('writer.sqlite'))
  let db, accounts
  try {
    lease.exec('BEGIN EXCLUSIVE')
    db = new DatabaseSync(file('identity.sqlite'))
    chmodSync(file('identity.sqlite'), 0o600)
    db.exec('PRAGMA foreign_keys=ON')
    const get = (q, ...a) => db.prepare(q).get(...a)
    const all = (q, ...a) => db.prepare(q).all(...a)
    const run = (q, ...a) => db.prepare(q).run(...a)
    const event = (actor, action, subject, result = 'ok') =>
      run(
        'INSERT INTO events(actor,action,subject,result,at) VALUES(?,?,?,?,?)',
        actor,
        action,
        subject,
        result,
        clock(),
      )
    function person(subject) {
      cleanText(subject, 255)
      run('INSERT OR IGNORE INTO people VALUES(?,?,?)', randomUUID(), issuer, subject)
      return get('SELECT id FROM people WHERE issuer=? AND subject=?', issuer, subject).id
    }
    if (bootstrap)
      transaction(db, () => {
        db.exec(schema)
        for (const row of bootstrap) {
          const org = randomUUID()
          requireThat(row.owner !== row.admin, 422, 'SEPARATE_PRINCIPALS')
          run('INSERT INTO orgs(id,name) VALUES(?,?)', org, cleanText(row.name))
          for (const role of ['owner', 'admin'])
            run('INSERT INTO members(org,person,role) VALUES(?,?,?)', org, person(row[role]), role)
          event(null, 'bootstrap', org)
        }
      })
    requireThat(get('PRAGMA user_version').user_version === 1, 409, 'IDENTITY_VERSION')
    accounts = registry(base, { team: true })
    const member = (org, u) =>
      get('SELECT * FROM members WHERE org=? AND person=? AND active=1', org, u)
    function governor(org, u, owner = false) {
      const m = member(org, u)
      requireThat(m, 404, 'NOT_FOUND')
      requireThat(m.role === 'owner' || (!owner && m.role === 'admin'))
    }
    function login(claims) {
      requireThat(
        claims?.iss === issuer && typeof claims.sub === 'string' && claims.sub,
        401,
        'LOGIN_FAILED',
      )
      return transaction(db, () => {
        const u = person(claims.sub),
          key = token()
        run('INSERT INTO sessions VALUES(?,?,?,?)', digest(key), u, clock(), clock())
        event(u, 'login', u)
        return key
      })
    }
    function session(key, fresh = false) {
      const id = digest(key || ''),
        s = get('SELECT * FROM sessions WHERE id=?', id),
        now = clock()
      requireThat(
        s && now - s.last_seen < 1800000 && now - s.issued < 43200000,
        401,
        'SESSION_REQUIRED',
      )
      if (fresh) requireThat(now - s.issued < 300000, 401, 'REAUTH_REQUIRED')
      if (now - s.last_seen > 10000) run('UPDATE sessions SET last_seen=? WHERE id=?', now, id)
      return s.person
    }
    const roles = (space, u) =>
      all(
        `SELECT g.role FROM grants g JOIN spaces s ON s.id=g.space
 JOIN members m ON m.org=s.org AND m.person=g.person WHERE m.active=1 AND g.space=? AND g.person=? AND status='active'`,
        space,
        u,
      ).map((r) => r.role)
    const visible = (u) =>
      all(
        `SELECT DISTINCT s.id,s.org,s.label,s.epoch,s.rev FROM spaces s JOIN members m ON s.org=m.org JOIN grants g ON g.space=s.id AND g.person=m.person WHERE m.active=1 AND m.person=? AND g.status='active'`,
        u,
      )
        .filter((s) => accounts.find(s.id))
        .map((s) => ({ ...s, roles: roles(s.id, u) }))
    const who = (u) => ({
      userId: u,
      organizations: all(
        'SELECT o.id,o.name,o.rev,m.role FROM orgs o JOIN members m ON o.id=m.org WHERE m.person=? AND active=1',
        u,
      ),
    })
    function invalidate(u) {
      run('DELETE FROM sessions WHERE person=?', u)
    }
    function revokeGrants(org, u) {
      run(
        "UPDATE grants SET status='revoked',rev=rev+1 WHERE (person=? OR (proposer=? AND status='pending')) AND space IN(SELECT id FROM spaces WHERE org=?)",
        u,
        u,
        org,
      )
      run('UPDATE spaces SET epoch=epoch+1 WHERE org=?', org)
      invalidate(u)
    }
    function govern(u, method, parts, b, version) {
      const [section, org, kind, id, verb] = parts
      const match = (v) =>
        requireThat(v === version, version == null ? 428 : 412, 'VERSION_REQUIRED')
      if (section === 'invitations' && org === 'accept' && method === 'POST') {
        const hash = digest(cleanText(b.proof)),
          inv = get('SELECT * FROM invites WHERE id=? AND target=? AND used IS NULL', hash, u)
        requireThat(inv, 404, 'NOT_FOUND')
        requireThat(inv.expires > clock(), 410, 'EXPIRED')
        run('UPDATE invites SET used=? WHERE id=?', clock(), hash)
        run(
          "INSERT INTO members(org,person,role) VALUES(?,?,'member') ON CONFLICT(org,person) DO UPDATE SET active=1,rev=rev+1 WHERE active=0",
          inv.org,
          u,
        )
        event(u, 'join', inv.org)
        return { org: inv.org }
      }
      requireThat(section === 'orgs', 404, 'NOT_FOUND')
      if (kind === 'owner-transfers' && id && verb === 'accept' && method === 'POST') {
        const row = get('SELECT * FROM transfers WHERE id=? AND org=? AND dst=?', id, org, u)
        requireThat(
          row && member(org, u) && member(org, row.src)?.role === 'owner' && row.expires > clock(),
          409,
          'INVALID_TRANSFER',
        )
        match(row.rev)
        requireThat(
          run('UPDATE orgs SET rev=rev+1 WHERE id=? AND rev=?', org, row.rev).changes,
          409,
          'STALE_TRANSFER',
        )
        run("UPDATE members SET role='admin',rev=rev+1 WHERE person=? AND org=?", row.src, org)
        run("UPDATE members SET role='owner',rev=rev+1 WHERE person=? AND org=?", u, org)
        invalidate(row.src)
        event(u, 'transfer', org)
        return { rev: row.rev + 1 }
      }
      governor(org, u)
      if (kind === 'owner-transfers' && method === 'POST' && !id) {
        governor(org, u, true)
        requireThat(member(org, b.person) && b.person !== u, 409, 'INVALID_TRANSFER')
        match(get('SELECT rev FROM orgs WHERE id=?', org).rev)
        const target = randomUUID()
        run(
          'INSERT INTO transfers VALUES(?,?,?,?,?,?)',
          target,
          org,
          u,
          b.person,
          version,
          clock() + 86400000,
        )
        event(u, 'offer', target)
        return { id: target, rev: version }
      }
      if (kind === 'members' && method === 'GET' && !id)
        return all('SELECT person,role,active,rev FROM members WHERE org=?', org)
      if (kind === 'members' && method === 'PATCH' && id) {
        const m = member(org, id)
        requireThat(m, 404, 'NOT_FOUND')
        requireThat(m.role !== 'owner', 409, 'LAST_OWNER')
        if (m.role === 'admin') governor(org, u, true)
        match(m.rev)
        requireThat(b.active === false, 422, 'DISABLE_ONLY')
        run("UPDATE members SET active=0,role='member',rev=rev+1 WHERE org=? AND person=?", org, id)
        run('UPDATE invites SET used=? WHERE org=? AND target=? AND used IS NULL', clock(), org, id)
        revokeGrants(org, id)
        event(u, 'disable', id)
        return { rev: version + 1 }
      }
      if (kind === 'invitations' && method === 'POST' && !id) {
        const proof = token(),
          target = person(b.subject)
        requireThat(!member(org, target), 409, 'ALREADY_MEMBER')
        run(
          'INSERT INTO invites VALUES(?,?,?,?,NULL)',
          digest(proof),
          org,
          target,
          clock() + 86400000,
        )
        event(u, 'invite', target)
        return { proof }
      }
      if (kind === 'spaces' && method === 'POST' && !id) {
        const label = cleanText(b.label, 40)
        const space = accounts.create(randomUUID(), (_, db, id) => initialize(db, id))
        run('INSERT INTO spaces(id,org,label) VALUES(?,?,?)', space.id, org, label)
        event(u, 'create', space.id)
        return { id: space.id, label }
      }
      if (kind === 'spaces' && verb === 'grants') {
        requireThat(get('SELECT id FROM spaces WHERE id=? AND org=?', id, org), 404, 'NOT_FOUND')
        if (method === 'DELETE') {
          const g = get(
            "SELECT * FROM grants WHERE space=? AND id=? AND status!='revoked'",
            id,
            parts[5] || '',
          )
          requireThat(g, 404, 'NOT_FOUND')
          match(g.rev)
          run("UPDATE grants SET status='revoked',rev=rev+1 WHERE id=?", g.id)
          run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', id)
          invalidate(g.person)
          event(u, 'revoke', g.id)
          return { rev: g.rev + 1 }
        }
        if (method === 'POST') {
          requireThat(u !== b.person && member(org, b.person) && roleCodes.includes(b.role))
          requireThat(
            !get(
              "SELECT id FROM grants WHERE space=? AND person=? AND role=? AND status!='revoked'",
              id,
              b.person,
              b.role,
            ),
            409,
            'ROLE_EXISTS',
          )
          const gid = randomUUID(),
            status = b.role === 'V' ? 'active' : 'pending'
          run('INSERT INTO grants VALUES(?,?,?,?,?,NULL,?,1)', gid, id, b.person, b.role, u, status)
          if (status === 'active') run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', id)
          event(u, 'grant.' + status, gid)
          return { id: gid, status, rev: 1 }
        }
      }
      if (kind === 'grants' && verb === 'confirm' && method === 'POST') {
        const g = get(
          "SELECT g.* FROM grants g JOIN spaces s ON s.id=g.space WHERE g.id=? AND s.org=? AND g.status='pending'",
          id,
          org,
        )
        requireThat(g && g.person !== u && g.proposer !== u && member(org, g.person))
        governor(org, g.proposer)
        match(g.rev)
        const next = [...roles(g.space, g.person), g.role]
        requireThat(
          !(next.includes('K') && (next.includes('F') || next.includes('D'))),
          409,
          'ROLE_CONFLICT',
        )
        run("UPDATE grants SET status='active',reviewer=?,rev=rev+1 WHERE id=?", u, id)
        run('UPDATE spaces SET epoch=epoch+1 WHERE id=?', g.space)
        event(u, 'confirm', id)
        return { id, status: 'active', rev: 2 }
      }
      requireThat(false, 404, 'NOT_FOUND')
    }
    return {
      accounts,
      login,
      session,
      visible,
      who,
      roles,
      event,
      logout(key) {
        const u = session(key)
        run('DELETE FROM sessions WHERE id=?', digest(key))
        event(u, 'logout', u)
      },
      govern: (...args) => transaction(db, () => govern(...args)),
      close() {
        accounts.close()
        db.close()
        lease.close()
      },
    }
  } catch (e) {
    accounts?.close()
    db?.close()
    lease.close()
    throw e
  }
}
