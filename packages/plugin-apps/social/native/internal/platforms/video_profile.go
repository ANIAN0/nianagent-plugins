package platforms

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/ANIAN0/nianagent-plugins/social/internal/core"
)

var (
	numericPlatformID = regexp.MustCompile("^[1-9][0-9]{0,19}$")
	douyinSecUID      = regexp.MustCompile("^MS4wLjAB[A-Za-z0-9_-]{8,192}$")
)

func resolveVideoProfile(platform, input string) (core.Source, error) {
	input = strings.TrimSpace(input)
	id := input
	host, prefix, valid, hint := "space.bilibili.com", "/", numericPlatformID, "请输入 B 站空间主页链接或数字 UID"
	if platform == "douyin" {
		host, prefix, valid, hint = "www.douyin.com", "/user/", douyinSecUID, "请输入抖音作者主页完整链接或 sec_uid，作品链接和抖音号无法作为主页"
	}
	invalid := func() (core.Source, error) {
		return core.Source{}, core.NewError(core.ErrCodeInvalidArgument, 400, false, "source", "check_url", hint, nil)
	}
	if !valid.MatchString(id) {
		u, err := url.Parse(input)
		if err != nil || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") || (!strings.EqualFold(u.Host, host) && !(platform == "douyin" && strings.EqualFold(u.Host, "douyin.com"))) || !strings.HasPrefix(u.Path, prefix) {
			return invalid()
		}
		id, _, _ = strings.Cut(strings.TrimPrefix(u.Path, prefix), "/")
		if !valid.MatchString(id) {
			return invalid()
		}
	}
	return core.Source{Platform: platform, RemoteUID: id, ProfileURL: "https://" + host + prefix + id, Name: platform + "_" + id}, nil
}

func videoCookieHeader(platform, host string, raw []byte) string {
	var pairs []string
	for _, line := range strings.Split(string(raw), "\n") {
		f := strings.Split(strings.TrimSpace(strings.TrimPrefix(line, "#HttpOnly_")), "\t")
		if len(f) != 7 {
			continue
		}
		domain := strings.TrimPrefix(strings.ToLower(f[0]), ".")
		if domain == host || domain == platform+".com" && strings.EqualFold(f[1], "TRUE") {
			pairs = append(pairs, f[5]+"="+f[6])
		}
	}
	if !strings.Contains(string(raw), "\t") {
		return strings.TrimSpace(string(raw))
	}
	return strings.Join(pairs, "; ")
}

// Scope the saved browser session to the identity endpoint. No cross-host redirects.
func verifyVideoSession(ctx context.Context, platform string, raw []byte) (VerifyResult, error) {
	endpoint := "https://api.bilibili.com/x/web-interface/nav"
	ref := "https://www.bilibili.com/"
	if platform == "douyin" {
		endpoint = "https://creator.douyin.com/web/api/media/user/info/?aid=1128"
		ref = "https://creator.douyin.com/"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return VerifyResult{}, err
	}
	cookie := videoCookieHeader(platform, req.URL.Hostname(), raw)
	login := VerifyResult{State: core.AccountAuthRequired, Message: "请重新登录 B 站并更新登录态"}
	if platform == "douyin" {
		login.Message = "请在同一浏览器登录抖音网页版和创作者中心后重试"
	}
	if cookie == "" {
		return login, nil
	}
	req.Header.Set("Cookie", cookie)
	req.Header.Set("Referer", ref)
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	client := http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	unavailable := core.NewError(core.ErrCodeSourceUnavailable, 502, true, platform, "retry", "暂时无法核验平台身份", nil)
	if err != nil {
		return VerifyResult{}, unavailable
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		return VerifyResult{State: core.AccountRateLimited, Message: "平台要求降低请求频率"}, nil
	}
	if res.StatusCode == 401 || res.StatusCode >= 300 && res.StatusCode < 400 {
		return login, nil
	}
	var body map[string]any
	dec := json.NewDecoder(io.LimitReader(res.Body, 1<<20))
	dec.UseNumber()
	if res.StatusCode != 200 || dec.Decode(&body) != nil {
		return VerifyResult{}, unavailable
	}
	if strField(body, "code") == "-352" || strField(body, "code") == "-412" {
		return VerifyResult{State: core.AccountRiskPaused, Message: "请在浏览器完成平台验证"}, nil
	}
	user, _ := body["data"].(map[string]any)
	if platform == "douyin" {
		user, _ = body["user_info"].(map[string]any)
		if user == nil {
			user, _ = body["user"].(map[string]any)
		}
	} else if !boolField(user, "isLogin") {
		return login, nil
	}
	uid := strField(user, "mid", "uid", "uid_str")
	if !numericPlatformID.MatchString(uid) {
		return login, nil
	}
	return VerifyResult{LoggedIn: true, State: core.AccountReady, LoginUID: uid, DisplayName: strField(user, "uname", "nickname"), Message: "已核验登录账号"}, nil
}
