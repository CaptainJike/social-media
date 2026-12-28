"""Offline browser fixture adapted from CaptainJike/social-media-upload-douyin (MIT).
Copyright (c) 2026 CaptainJike. See modules/publishing/douyin_upload.py for license.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "modules" / "publishing"))
import douyin_upload as upload

MANAGE = '<h1>内容管理</h1><article>扫码登录</article><input placeholder="搜索作品标题、正文">'
UPLOAD = """<h1>发布视频</h1>上传视频<input type=file accept="image/*">
<input id=video type=file accept=".mov, video/mp4" onchange="pick(this)">"""
EDITOR = """
<input placeholder="填写作品标题"><div class="editor-kit-container" contenteditable="true">&#8203;</div>
<button onclick="choose.hidden=false">设置封面</button>
<button id=choose hidden onclick="coverBox.showModal()">选择封面</button>
<div hidden><span>上传封面<input type=file accept="image/*"></span></div>
<dialog id=coverBox>
  <span>设置横封面</span>
  <div><span>上传封面<input id=cover type=file accept="image/*"
    onchange="sessionStorage.cover=this.files[0].name; horizontal.disabled=false"></span></div>
  <button id=horizontal disabled onclick="finish.disabled=false">设置横封面</button>
  <button id=finish disabled onclick="coverBox.close(); picture.src='data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='">完成</button>
</dialog>
<div class="coverControl-test">竖封面3:4<img id=picture></div>
<div><span>自主声明</span><button id=declaration onclick="ai.showModal()">请选择自主声明</button></div>
<dialog id=ai>
  <b>对作品内容添加声明</b>
  <label><input id=option type=radio onchange="confirmAI.disabled=false">内容由AI生成</label>
  <span>无需添加自主声明</span>
  <button id=confirmAI disabled onclick="ai.close(); declaration.textContent='内容由AI生成'">确定</button>
</dialog>
<button>预览视频</button><video></video>
<button onclick="sessionStorage.published='yes'">发布</button>
<button onclick="sessionStorage.published='yes'">定时发布</button>"""
SETUP = """
<script>
function pick(input) {
  sessionStorage.video = input.files[0].name;
  sessionStorage.count = Number(sessionStorage.count || 0) + 1;
  history.pushState({}, '', 'post/video');
  document.body.innerHTML = document.querySelector('template').innerHTML;
  const player = document.querySelector('video');
  Object.defineProperties(player, {readyState:{value:3}, duration:{value:7}});
  const el = document.querySelector('[contenteditable]');
  el.addEventListener('keydown', e => {
    if (e.key!==' ') return;
    e.preventDefault();
    const node=getSelection().anchorNode, hash=node.data.lastIndexOf('#');
    if (hash<0) return;
    const chip = document.createElement('span');
    chip.contentEditable='false';
    chip.dataset.mention='1';
    chip.textContent=node.data.slice(hash);
    node.data=node.data.slice(0,hash);
    const tail=document.createTextNode(String.fromCharCode(160));
    node.after(chip,tail);
    getSelection().collapse(tail,1);
  });
}
</script>"""


scenario = sys.argv[1]
pages = []
events = upload.report


def offline(pw, root):
    def intercept(route):
        url = route.request.url
        if url == upload.BASE + "manage":
            body = MANAGE
        elif url == upload.BASE + "upload":
            body = UPLOAD + "<template>" + EDITOR + "</template>" + SETUP
            if scenario == "draft":
                body += "<p>继续编辑</p>"
            elif scenario == "failure":
                body = body.replace("history.pushState", "document.body.innerText='上传失败';return;history.pushState")
        else:
            route.abort()
            return
        route.fulfill(content_type="text/html; charset=utf-8", body="<!doctype html>" + body)

    context = pw.chromium.launch_persistent_context(
        root / "browser-test", channel="chrome", headless=True, service_workers="block"
    )
    context.route("**/*", intercept)
    pages.extend(context.pages)
    return context


def report(phase, **fields):
    if phase in ("ready", "manage", "error") and pages:
        page = pages[0]
        data = page.evaluate("({...sessionStorage})")
        assert "published" not in data
        assert data.get("count") == ("1" if phase == "ready" or scenario == "failure" else None)
        if phase == "ready":
            assert data["cover"] == "cover.png"
            assert page.locator("#declaration").inner_text() == upload.STATEMENT
            assert page.locator("[data-mention]").all_inner_texts() == ["#摄影", "#测试"]
        page.close()
    events(phase, **fields)


upload.open_browser = offline
upload.report = report
upload.main()
