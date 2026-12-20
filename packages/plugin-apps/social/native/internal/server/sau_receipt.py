"""Embedded adapter for the pinned SAU build. No account state leaves SAU."""
import asyncio
import base64
import json
import re
import sys
from urllib.parse import parse_qs, urlsplit

from patchright.async_api import Browser, Locator, async_playwright


def public_link(platform, value):
    if not isinstance(value, str):
        return ""
    patterns = {
        "douyin": r"https://www\.douyin\.com/(video|note)/\d{10,24}",
        "xiaohongshu": r"https://www\.xiaohongshu\.com/explore/[0-9a-f]{24}",
        "wechat": r"https://mp\.weixin\.qq\.com/s/[\w-]{8,100}",
    }
    base = value.split("?")[0].rstrip("/")
    return base if re.fullmatch(patterns[platform], base) else ""


async def verify(platform, link, title):
    # Never reuse the creator's login to establish public visibility.
    if not link or public_link(platform, link) != link:
        return
    async with async_playwright() as engine:
        browser = await engine.chromium.launch(headless=True)
        try:
            page = await browser.new_page()
            response = await page.goto(link, wait_until="domcontentloaded", timeout=25000)
            if not response or not response.ok:
                return
            await page.wait_for_timeout(2500)
            if public_link(platform, page.url) != link:
                return
            data = await page.evaluate("""() => ({
              title: document.querySelector('meta[property="og:title"]')?.content
                || document.querySelector('#activity-name')?.textContent || document.title,
              canonical: document.querySelector('link[rel=canonical]')?.href
                || document.querySelector('meta[property="og:url"]')?.content,
              text: document.body.innerText.slice(0, 16000),
              uid: document.querySelector('meta[property="article:author_id"]')?.content
                || document.querySelector('[data-author-id]')?.getAttribute('data-author-id'),
              time: document.querySelector('meta[property="article:published_time"]')?.content
            })""")
            def normalized(s):
                return re.sub(r"\s+", "", s or "")
            headline = normalized(data["title"])
            wanted = normalized(title)
            if not wanted or not (headline == wanted or any(
                    headline.startswith(wanted + sep) for sep in ("-", "—", "|", "·", "#"))):
                return
            if data["canonical"] and public_link(platform, data["canonical"]) != link:
                return
            if wanted not in normalized(data["text"]):
                return
            if re.search("审核中|作品已删除|笔记已删除|暂时无法查看|仅自己可见|内容已被删除", data["text"]):
                return
            print(json.dumps({"link": link, "published": data["time"], "uid": data["uid"]}))
        finally:
            await browser.close()


def run():
    import sau_cli
    platform, action = sys.argv[1:3]
    hosts = {"douyin": "creator.douyin.com", "xiaohongshu": "creator.xiaohongshu.com",
             "wechat": "mp.weixin.qq.com"}
    links = set()
    original = Browser.new_context
    click = Locator.click
    submitted = None
    wechat_steps = set()

    async def check_broadcast(page):
        # The upstream --no-broadcast flag skips toggling, which can leave an
        # already-enabled switch on. Check the visible dialog before confirming.
        switch = page.locator('.weui-desktop-switch:visible, [role="switch"]:visible')
        if await switch.count() != 1:
            return False
        async def enabled():
            value = await switch.get_attribute("aria-checked", timeout=1200)
            if value in ("true", "false"):
                return value == "true"
            classes = (await switch.get_attribute("class", timeout=1200) or "").split()
            if any(c in ("on", "checked", "is-checked", "weui-desktop-switch_on") for c in classes):
                return True
            if any(c in ("off", "weui-desktop-switch_off", "weui-desktop-switch") for c in classes):
                return False
            return None
        wanted = "--no-broadcast" not in sys.argv[3:]
        current = await enabled()
        if current is None:
            return False
        if current != wanted:
            await click(switch, timeout=3000)
            await page.wait_for_timeout(300)
        return await enabled() == wanted

    async def single_submit(locator, *args, **kwargs):
        nonlocal submitted
        # SAU retries a click if the creator's redirect takes more than 3s.
        # After the first attempt let it wait for navigation, never click again.
        if urlsplit(locator.page.url).hostname == hosts[platform]:
            try:
                label = (await locator.inner_text(timeout=1000)).strip()
            except Exception:
                label = ""
            label = re.sub(r"\s+", "", label)
            if platform == "wechat" and (label == "发表" or "继续发表" in label):
                try:
                    step = "继续发表" if "继续发表" in label else "发表"
                    if step == "发表" and "发表" in wechat_steps:
                        step = "confirm"
                    if step in wechat_steps or (step == "confirm" and not await check_broadcast(locator.page)):
                        raise ValueError()
                    if step == "继续发表" and ("confirm" not in wechat_steps or "--no-broadcast" in sys.argv[3:]):
                        raise ValueError()
                    wechat_steps.add(step)
                    submitted = asyncio.get_running_loop().time()
                except Exception:
                    print("MOON_BROADCAST_UNCONFIRMED", flush=True)
                    raise SystemExit(4)
            if platform != "wechat" and label in ("发布", "定时发布"):
                if submitted is not None:
                    if asyncio.get_running_loop().time() - submitted > 90:
                        raise SystemExit(3)
                    return
                submitted = asyncio.get_running_loop().time()
        return await click(locator, *args, **kwargs)

    def remember_id(value):
        key = str(value)
        if platform == "douyin" and re.fullmatch(r"\d{10,24}", key):
            kind = "note" if action == "upload-note" else "video"
            links.add(f"https://www.douyin.com/{kind}/{key}")
        if platform == "xiaohongshu" and re.fullmatch(r"[0-9a-f]{24}", key):
            links.add(f"https://www.xiaohongshu.com/explore/{key}")

    def navigation(frame):
        url = urlsplit(frame.url)
        if frame.parent_frame or url.hostname != hosts[platform]:
            return
        if platform == "xiaohongshu" and url.path == "/publish/success":
            for name in ("noteId", "note_id"):
                for key in parse_qs(url.query).get(name, []):
                    remember_id(key)

    async def observe(response):
        try:
            url = urlsplit(response.url)
            if (url.hostname != hosts[platform] or response.request.method != "POST"
                    or submitted is None
                    or not response.ok or not re.search(r"/(create|publish|publish_note|operate_appmsg|masssend|note)(/|$)", url.path)):
                return
            value = await response.json()
            if not isinstance(value, dict) or value.get("success") is False:
                return
            if any(value.get(k, 0) not in (0, "0", 200, "200") for k in ("code", "status_code")):
                return
            for item in (value, value.get("data"), value.get("item")):
                if not isinstance(item, dict):
                    continue
                for k in ("share_url", "article_url", "publish_url", "url"):
                    link = public_link(platform, item.get(k))
                    if link:
                        links.add(link)
                if platform == "douyin":
                    remember_id(item.get("item_id") or item.get("aweme_id"))
                if platform == "xiaohongshu":
                    remember_id(item.get("note_id") or item.get("noteId"))
        except Exception:
            # Missing evidence never changes SAU's own execution path.
            return

    async def watched(browser, *args, **kwargs):
        context = await original(browser, *args, **kwargs)
        context.on("response", observe)
        context.on("page", lambda page: page.on("framenavigated", navigation))
        return context

    if action in ("login", "check"):
        # Read only the current account label, on a page SAU already opened.
        close = Browser.close

        async def close_with_name(browser, *args, **kwargs):
            try:
                for context in browser.contexts:
                    for page in context.pages:
                        if urlsplit(page.url).hostname != hosts[platform]:
                            continue
                        label = page.locator(
                            'header [class*="nickname"],header [class*="user-name"],'
                            '[class*="header"] [class*="nickname"],'
                            '[class*="header"] [class*="user-name"],.user-info .name'
                        )
                        if await label.count() == 1:
                            name = (await label.inner_text(timeout=800)).strip()
                            if name and len(name) <= 64:
                                profile = {"nickname": name}
                                try:
                                    # Use only the visible account header. Never download an
                                    # avatar URL or expose its signed query to the workbench.
                                    box = label.locator("xpath=..")
                                    uid = await box.get_attribute("data-user-id", timeout=500)
                                    if uid and re.fullmatch(r"[a-zA-Z0-9_-]{3,100}", uid):
                                        profile["uid"] = uid
                                    avatar = box.locator('img[class*="avatar"]:visible, [class*="avatar"] img:visible')
                                    if await avatar.count() == 1:
                                        bounds = await avatar.bounding_box(timeout=500)
                                        if bounds and max(bounds["width"], bounds["height"]) <= 128:
                                            img = await avatar.screenshot(type="jpeg", quality=78, timeout=1200)
                                            if len(img) < 12000:
                                                profile["avatar"] = base64.b64encode(img).decode()
                                except Exception:
                                    pass
                                print("MOON_PROFILE=" + json.dumps(profile), flush=True)
            except Exception:
                pass
            return await close(browser, *args, **kwargs)

        Browser.close = close_with_name
        try:
            return sau_cli.main()
        finally:
            Browser.close = close

    Browser.new_context = watched
    Locator.click = single_submit
    try:
        return sau_cli.main()
    finally:
        Locator.click = click
        Browser.new_context = original
        if len(links) == 1:
            print("MOON_RECEIPT=" + next(iter(links)), flush=True)


if sys.argv[1] == "verify":
    asyncio.run(verify(*sys.argv[2:]))
else:
    sys.exit(run())
