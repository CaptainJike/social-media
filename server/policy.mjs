import { requireThat as check } from '../storage/identity.mjs'
export const permissions = Object.freeze({
  'space.enter': 'MERPFKDVA',
  'space.manage': 'M',
  'config.read': 'MERPDV',
  'config.write': 'M',
  'project.read': 'MERV',
  'project.write': 'E',
  'asset.write': 'E',
  'asset.preview': 'MERV',
  'asset.download': 'E',
  'artifact.view': 'MERPV',
  'artifact.export': 'E',
  'job.create': 'E',
  'job.read': 'ME',
  'job.cancel': 'ME',
  'credential.manage': 'K',
  'transfer.approve': 'D',
  'budget.manage': 'F',
  'spend.approve': 'F',
  'cost.read': 'F',
  'cost.reconcile': 'F',
  'review.decide': 'R',
  'delivery.prepare': 'P',
  'delivery.confirm': 'P',
  'integration.manage': 'M',
  'audit.read': 'A',
  'analytics.write': 'EP',
})
export function allows(roles, action) {
  return (
    Object.hasOwn(permissions, action) &&
    roles.some((r) => r.length === 1 && permissions[action].includes(r))
  )
}
export function authorize(auth, key, space, action, epoch) {
  const user = auth.session(key)
  const info = auth.visible(user).find((x) => x.id === space)
  check(info, 404, 'NOT_FOUND')
  check(epoch === undefined || info.epoch === epoch, 403, 'POLICY_CHANGED')
  check(allows(info.roles, action))
  return { user, info }
}
