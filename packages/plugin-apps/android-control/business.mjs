import { businessTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { androidControlOperations } from "./contract.mjs"

export const business = businessTools({
  id: "android-control",
  label: "安卓设备",
  operations: androidControlOperations,
  respectReadOnly: true,
  guide: {
    read: "先刷新设备列表，按序列号核对设备。",
    run: "切换 TCP 调试模式将改变设备网络监听状态。",
  },
  groups: {
    devices: [
      "read",
      "设备列表和连通性",
      {
        status: "status",
        refresh_devices: "refresh-devices",
        probe_device: "probe-device",
      },
    ],
    wireless: [
      "write",
      "连接或断开已配对的无线设备",
      {
        connect_wireless: "connect-wireless",
        disconnect_wireless: "disconnect-wireless",
      },
    ],
    tcpip: [
      "write",
      "启用设备网络调试端口",
      {
        enable_tcpip: "enable-tcpip",
      },
    ],
    mirror: [
      "write",
      "启停原生投屏",
      {
        start_mirror: "start-mirror",
        stop_mirror: "stop-mirror",
      },
    ],
  },
})
