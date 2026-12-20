# 本机 API 与分页

本仓库使用 http://127.0.0.1:41595/api/。以下路径相对此地址。先 GET library/info，检查 HTTP 状态、status 为 success、data.library.path 和 data.folders。不要把本机路径回传到不必要的上下文。

GET v2/item/get?folders=FOLDER_ID&limit=500&offset=0，按实际 ID 编码查询。读取 data 内的 total、offset 和 data 数组。按原始返回行数推进 offset，排除 isDeleted，复核 folders 包含目标 ID。总数变化、偏移不符、重复 ID 或提前空页时重新读取。多页操作前后复核库和成员。

GET v2/folder/get?limit=1000 读取目录树，检查是否截断。写入用 POST JSON，例如 v2/item/update 的请求体含 id 和要修改的字段。数组字段先合并再提交。参阅 import、organize。
