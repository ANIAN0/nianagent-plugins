import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { lstat, mkdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { publishStagedFile } from "@moon/plugin-app-kit/download-file.mjs";
import { parseUiTreeXml } from "./ui-tree.mjs";

export function wirelessAddress(value, pairing = false) {
  const match = /^(\[[a-fA-F0-9:]+\]|[\d.]+)(?::(\d{1,5}))?$/.exec(String(value).trim());
  if (!match || !isIP(match[1].replace(/[\[\]]/g, "")) || (pairing && !match[2]))
    throw new Error("请输入有效的设备 IP 和端口。");
  const port = Number(match[2] ?? 5555);
  if (port < 1 || port > 65535) throw new Error("端口必须为 1–65535。");
  return match[1] + ":" + port;
}

function quoted(path) {
  if (
    !path.startsWith("/") ||
    /[\x00-\x1f]/.test(path) ||
    path.split("/").some((p) => p === "." || p === "..")
  )
    throw new Error("请提供设备端绝对路径。");
  return "'" + path.replaceAll("'", "'\\''") + "'";
}

export function diagnoseAdbError(message) {
  const text = String(message || "");
  if (/unauthorized/i.test(text)) {
    return "设备未授权 USB 调试：请在手机屏幕上勾选「一律允许」并确认授权弹窗。";
  }
  if (/INJECT_EVENTS/i.test(text)) {
    return "系统拒绝注入输入事件（INJECT_EVENTS）：小米/红米等设备请在开发者选项中开启「USB 调试（安全设置）」并重启手机。";
  }
  if (/offline/i.test(text)) {
    return "设备处于离线状态（offline）：请重新插拔数据线或重连无线调试。";
  }
  if (/device\s+['"]?[^'"]+['"]?\s+not found|no devices\/emulators found/i.test(text)) {
    return "未找到目标设备：请确认设备已连接且在设备列表中处于在线状态。";
  }
  return text.trim() || "ADB 执行失败。";
}

function parseDevicesLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("List of devices")) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2) return null;
  const serial = parts[0];
  const rawState = parts[1];
  const state =
    rawState === "device" || rawState === "unauthorized" || rawState === "offline"
      ? rawState
      : "unknown";
  let model = "";
  for (const token of parts.slice(2)) {
    if (token.startsWith("model:")) {
      model = token.slice(6).replace(/_/g, " ");
    }
  }
  const transport =
    serial.includes(":") || serial.includes("_adb-tls-connect._tcp") ? "tcpip" : "usb";
  return {
    serial,
    transportId: parts.find((token) => token.startsWith("transport_id:")) ?? "",
    state,
    transport,
    model,
  };
}

export function createAdbClient({ run, runBinary, getAdbPath, cleanDeviceFile }) {
  const execAdb = async (args, options = {}) => {
    const adbPath = getAdbPath();
    if (!adbPath) {
      throw new Error("未检测到可用的 adb，请先安装 scrcpy/ADB 或配置路径。");
    }
    const res = await run(adbPath, args, {
      timeoutMs: options.timeoutMs ?? 20000,
      signal: options.signal,
      label: options.label || `adb ${args[0] || ""}`.trim(),
    });
    if (res.code !== 0 && !options.allowFailure) {
      throw new Error(diagnoseAdbError(res.stderr || res.stdout));
    }
    return res;
  };

  const execAdbBinary = async (args, options = {}) => {
    const adbPath = getAdbPath();
    if (!adbPath) {
      throw new Error("未检测到可用的 adb，请先安装 scrcpy/ADB 或配置路径。");
    }
    const res = await runBinary(adbPath, args, {
      timeoutMs: options.timeoutMs ?? 20000,
      signal: options.signal,
      label: options.label || "adb binary",
    });
    if (res.code !== 0) {
      throw new Error(diagnoseAdbError(res.stderr?.toString("utf8") || ""));
    }
    return res.stdout;
  };

  const listDevices = async (signal) => {
    const res = await execAdb(["devices", "-l"], { signal, timeoutMs: 8000 });
    const raw = res.stdout.split(/\r?\n/).map(parseDevicesLine).filter(Boolean);

    const enriched = await Promise.all(
      raw.map(async (item) => {
        if (item.state !== "device") {
          return {
            ...item,
            model: item.model || item.serial,
            androidVersion: "",
            issue:
              item.state === "unauthorized"
                ? "请在手机端确认「允许 USB 调试」授权弹窗。"
                : item.state === "offline"
                  ? "设备离线，请重新插拔或重连。"
                  : `设备状态异常（${item.state}）。`,
          };
        }
        try {
          const propsRes = await execAdb(
            [
              "-s",
              item.serial,
              "shell",
              "getprop ro.product.model && getprop ro.build.version.release",
            ],
            { signal, timeoutMs: 5000, allowFailure: true },
          );
          const lines = propsRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          return {
            ...item,
            model: lines[0] || item.model || item.serial,
            androidVersion: lines[1] || "",
            issue: "",
          };
        } catch {
          return {
            ...item,
            model: item.model || item.serial,
            androidVersion: "",
            issue: "",
          };
        }
      }),
    );
    return enriched;
  };

  const getScreenSize = async (serial, signal, png) => {
    const sizeRes = await execAdb(["-s", serial, "shell", "wm", "size"], {
      signal,
      timeoutMs: 5000,
      allowFailure: true,
    });
    const overrideMatch = sizeRes.stdout.match(/Override size:\s*(\d+)x(\d+)/i);
    const physicalMatch = sizeRes.stdout.match(/Physical size:\s*(\d+)x(\d+)/i);
    const match = overrideMatch || physicalMatch;
    if (!match) return screenshotSize(serial, signal, png);
    let width = Number(match[1]),
      height = Number(match[2]);

    const rotRes = await execAdb(
      ["-s", serial, "shell", "dumpsys input | grep SurfaceOrientation"],
      { signal, timeoutMs: 5000, allowFailure: true },
    );
    const rotMatch = rotRes.stdout.match(/SurfaceOrientation:\s*(\d)/);
    if (!rotMatch) return screenshotSize(serial, signal, png);
    const rotation = Number(rotMatch[1]);
    if (rotation === 1 || rotation === 3) [width, height] = [height, width];
    return { width, height, rotation };
  };

  const getDeviceInfo = async (serial, signal) => {
    const [propsRes, screen, batteryRes, topRes] = await Promise.all([
      execAdb(
        [
          "-s",
          serial,
          "shell",
          "getprop ro.product.manufacturer && getprop ro.product.model && getprop ro.build.version.release && getprop ro.build.version.sdk",
        ],
        { signal, timeoutMs: 5000, allowFailure: true },
      ),
      getScreenSize(serial, signal),
      execAdb(["-s", serial, "shell", "dumpsys battery"], {
        signal,
        timeoutMs: 5000,
        allowFailure: true,
      }),
      execAdb(
        [
          "-s",
          serial,
          "shell",
          "dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity'",
        ],
        { signal, timeoutMs: 5000, allowFailure: true },
      ),
    ]);

    const props = propsRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const batteryLevelMatch = batteryRes.stdout.match(/level:\s*(\d+)/i);
    const batteryLevel = batteryLevelMatch ? Number(batteryLevelMatch[1]) : null;
    const topMatch = topRes.stdout.match(/([a-zA-Z0-9_.]+\/[a-zA-Z0-9_.]+)/);
    const foregroundApp = topMatch ? topMatch[1] : "";

    return {
      serial,
      manufacturer: props[0] || "",
      model: props[1] || serial,
      androidVersion: props[2] || "",
      sdk: props[3] ? Number(props[3]) : null,
      screenWidth: screen.width,
      screenHeight: screen.height,
      rotation: screen.rotation,
      batteryLevel,
      foregroundApp,
    };
  };

  const screenshot = async (serial, signal) => {
    const buffer = await execAdbBinary(["-s", serial, "exec-out", "screencap", "-p"], {
      signal,
      timeoutMs: 15000,
      label: "adb screencap",
    });
    if (
      !buffer ||
      buffer.length < 33 ||
      buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      buffer.toString("ascii", 12, 16) !== "IHDR" ||
      buffer.toString("ascii", buffer.length - 8, buffer.length - 4) !== "IEND"
    ) {
      throw new Error("设备截图返回空数据，请检查设备是否处于锁屏或受保护界面。");
    }
    return buffer;
  };

  const screenshotSize = async (serial, signal, buffer) => {
    const png = buffer ?? (await screenshot(serial, signal));
    const width = png.readUInt32BE(16),
      height = png.readUInt32BE(20);
    if (!width || !height) throw new Error("无法确认屏幕尺寸。");
    return { width, height, rotation: null };
  };

  const dumpUiTree = async (serial, options = {}, signal) => {
    const path = "/data/local/tmp/moon-ui-" + randomUUID() + ".xml";
    try {
      for (const flags of [[], ["--compressed"]]) {
        const result = await execAdb(
          ["-s", serial, "shell", "uiautomator", "dump", ...flags, path],
          { signal, timeoutMs: 12000, allowFailure: true },
        );
        if (
          result.code !== 0 ||
          /could not get idle state|ERROR:/i.test(result.stdout + result.stderr)
        ) {
          if (!flags.length) continue;
          throw new Error(diagnoseAdbError(result.stderr || result.stdout || "控件树导出失败。"));
        }
        const xml = (
          await execAdbBinary(["-s", serial, "exec-out", "cat", path], { signal, timeoutMs: 8000 })
        ).toString("utf8");
        if (!xml.includes("<hierarchy") || !xml.includes("</hierarchy>"))
          throw new Error("控件树不完整，请重新观察。");
        return parseUiTreeXml(xml, options);
      }
    } finally {
      await cleanDeviceFile(serial, quoted(path));
    }
  };

  const listApps = async (serial, options = {}, signal) => {
    const includeSystem = Boolean(options.includeSystem);
    const filter = String(options.query || "")
      .trim()
      .toLowerCase();
    const args = ["-s", serial, "shell", "pm", "list", "packages"];
    if (!includeSystem) args.push("-3");
    const res = await execAdb(args, { signal, timeoutMs: 10000 });
    let packages = res.stdout
      .split(/\r?\n/)
      .map((line) => line.replace(/^package:/, "").trim())
      .filter(Boolean);
    if (filter) {
      packages = packages.filter((pkg) => pkg.toLowerCase().includes(filter));
    }
    packages.sort();
    return packages;
  };

  async function waitForDevice(serial, online, signal) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const result = await execAdb(["devices", "-l"], { signal, timeoutMs: 3000 });
      const device = result.stdout
        .split(/\r?\n/)
        .map(parseDevicesLine)
        .find((d) => d?.serial === serial);
      if (online ? device?.state === "device" : !device) return;
      if (device?.state === "unauthorized" && online)
        throw new Error("设备尚未授权，请在手机端确认。");
      await wait(350, undefined, { signal });
    }
    throw new Error("未确认设备" + (online ? "上线" : "断开") + "，请刷新设备列表。");
  }

  const connectWireless = async (address, signal) => {
    const serial = wirelessAddress(address);
    const res = await execAdb(["connect", serial], {
      signal,
      timeoutMs: 10000,
      allowFailure: true,
    });
    const message = (res.stdout || res.stderr || "").trim();
    if (res.code !== 0 || !/^(already )?connected to /i.test(message))
      throw new Error(message || "连接失败。");
    await waitForDevice(serial, true, signal);
    return { ok: true, serial, message };
  };

  const pairWireless = async (address, pairingCode, signal) => {
    const target = wirelessAddress(address, true);
    const code = String(pairingCode || "").trim();
    if (!/^\d{6}$/.test(code)) {
      throw new Error("请输入配对 IP:端口 与 6 位配对码。");
    }
    const res = await execAdb(["pair", target, code], {
      signal,
      timeoutMs: 15000,
    });
    const out = (res.stdout || res.stderr || "").trim();
    if (!/successfully paired/i.test(out)) {
      throw new Error(out || "无线调试配对失败。");
    }
    return { ok: true, message: out };
  };

  const getDeviceIp = async (serial, signal) => {
    const routeRes = await execAdb(["-s", serial, "shell", "ip", "route"], {
      signal,
      timeoutMs: 5000,
      allowFailure: true,
    });
    const match = routeRes.stdout.match(/src\s+(\d+\.\d+\.\d+\.\d+)/);
    if (match) return match[1];
    const wlanRes = await execAdb(["-s", serial, "shell", "ip -f inet addr show wlan0"], {
      signal,
      timeoutMs: 5000,
      allowFailure: true,
    });
    const wlanMatch = wlanRes.stdout.match(/inet\s+(\d+\.\d+\.\d+\.\d+)/);
    return wlanMatch ? wlanMatch[1] : null;
  };

  const enableTcpip = async (serial, port = 5555, signal) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("无线端口无效。");
    const ip = await getDeviceIp(serial, signal);
    if (!ip) {
      throw new Error("未获取到设备 Wi-Fi IP，请确认手机已连接同一局域网 Wi-Fi。");
    }
    await execAdb(["-s", serial, "tcpip", String(port)], {
      signal,
      timeoutMs: 10000,
    });
    const address = wirelessAddress(ip + ":" + port);
    for (let attempt = 1; attempt <= 4; attempt++) {
      await wait(400 * attempt, undefined, { signal });
      const res = await execAdb(["connect", address], {
        signal,
        timeoutMs: 5000,
        allowFailure: true,
      });
      if (res.code === 0 && /^(already )?connected to /i.test(res.stdout.trim())) break;
    }
    await waitForDevice(address, true, signal);
    return { ok: true, address };
  };

  const disconnectWireless = async (serial, signal) => {
    if (!serial || serial.startsWith("-") || /\s/.test(serial))
      throw new Error("无线设备标识无效。");
    await execAdb(["disconnect", serial], { signal, timeoutMs: 8000 });
    await waitForDevice(serial, false, signal);
    return { ok: true };
  };

  const installApk = async (serial, apkPath, signal) => {
    if (!/\.apk$/i.test(apkPath) || !(await lstat(apkPath)).isFile())
      throw new Error("请选择常规 APK 文件。");
    const res = await execAdb(["-s", serial, "install", "-r", apkPath], {
      signal,
      timeoutMs: 120000,
    });
    const out = (res.stdout || "").trim();
    if (!/^Success\b/im.test(out)) {
      throw new Error(out || "APK 安装失败。");
    }
    return out;
  };

  const remoteSize = async (serial, path, signal) => {
    const q = quoted(path);
    const res = await execAdb(
      ["-s", serial, "shell", "test -f " + q + " && test ! -L " + q + " && stat -c %s " + q],
      { signal, timeoutMs: 6000 },
    );
    const size = Number(res.stdout.trim());
    if (!/^\d+$/.test(res.stdout.trim()) || !Number.isSafeInteger(size))
      throw new Error("无法确定设备文件大小。");
    return size;
  };
  const pushFile = async (serial, localPath, remotePath, signal, override) => {
    const source = await lstat(localPath);
    if (!source.isFile()) throw new Error("只支持推送常规文件。");
    if (remotePath.endsWith("/")) throw new Error("请指定目标文件名。");
    const target = quoted(remotePath);
    const temp =
      remotePath.slice(0, remotePath.lastIndexOf("/") + 1) + ".moon-" + randomUUID() + ".part";
    const part = quoted(temp);
    try {
      await execAdb(["-s", serial, "push", localPath, temp], { signal, timeoutMs: 120000 });
      if ((await remoteSize(serial, temp, signal)) !== source.size)
        throw new Error("推送大小不匹配，未发布文件。");
      const command =
        "test ! -L " +
        target +
        " && (test ! -e " +
        target +
        (override ? " || test -f " + target : "") +
        ") && mv " +
        (override ? "" : "-n ") +
        part +
        " " +
        target +
        " && test ! -e " +
        part;
      await execAdb(["-s", serial, "shell", command], { signal, timeoutMs: 8000 }).catch(() => {
        throw new Error("设备文件发布未确认，请检查目标路径。覆盖已有文件需 override=true。");
      });
      if ((await remoteSize(serial, remotePath, signal)) !== source.size)
        throw new Error("设备端文件大小未确认。");
    } finally {
      await cleanDeviceFile(serial, part);
    }
  };

  const pullFile = async (serial, remotePath, localPath, signal, override = false) => {
    const size = await remoteSize(serial, remotePath, signal);
    await mkdir(dirname(localPath), { recursive: true });
    const temp = join(dirname(localPath), ".moon-" + randomUUID() + ".part");
    try {
      await execAdb(["-s", serial, "pull", remotePath, temp], { signal, timeoutMs: 120000 });
      await publishStagedFile(temp, localPath, signal, size, override);
    } finally {
      await unlink(temp).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  };

  const stopApp = async (serial, packageName, signal) => {
    await execAdb(["-s", serial, "shell", "am", "force-stop", packageName], {
      signal,
      timeoutMs: 8000,
    });
  };

  const launchApp = async (serial, packageName, signal) => {
    const res = await execAdb(
      [
        "-s",
        serial,
        "shell",
        "monkey",
        "-p",
        packageName,
        "-c",
        "android.intent.category.LAUNCHER",
        "1",
      ],
      { signal, timeoutMs: 8000, allowFailure: true },
    );
    if (res.code !== 0) {
      throw new Error(res.stderr || res.stdout || `无法启动应用 ${packageName}`);
    }
  };

  const fallbackTap = async (serial, x, y, signal) => {
    await execAdb(["-s", serial, "shell", "input", "tap", String(x), String(y)], {
      signal,
      timeoutMs: 8000,
    });
  };

  const fallbackSwipe = async (serial, x1, y1, x2, y2, durationMs, signal) => {
    await execAdb(
      [
        "-s",
        serial,
        "shell",
        "input",
        "swipe",
        String(x1),
        String(y1),
        String(x2),
        String(y2),
        String(durationMs),
      ],
      { signal, timeoutMs: 10000 },
    );
  };

  const fallbackKeyevent = async (serial, keycode, signal) => {
    await execAdb(["-s", serial, "shell", "input", "keyevent", String(keycode)], {
      signal,
      timeoutMs: 8000,
    });
  };

  const fallbackText = async (serial, text, signal) => {
    if (/[^\x20-\x7e]/.test(text)) {
      throw new Error(
        "当前处于 ADB 降级模式，adb shell input text 不支持中文或非 ASCII 字符；请确保 scrcpy-server 控制通道可用。",
      );
    }
    const escaped = text.replace(/([\\ "'`$&|;()<>?*~])/g, "\\$1");
    await execAdb(["-s", serial, "shell", "input", "text", escaped], {
      signal,
      timeoutMs: 10000,
    });
  };

  return {
    execAdb,
    listDevices,
    getScreenSize,
    getDeviceInfo,
    screenshot,
    screenshotSize,
    dumpUiTree,
    listApps,
    connectWireless,
    pairWireless,
    enableTcpip,
    disconnectWireless,
    installApk,
    pushFile,
    pullFile,
    stopApp,
    launchApp,
    fallbackTap,
    fallbackSwipe,
    fallbackKeyevent,
    fallbackText,
  };
}
