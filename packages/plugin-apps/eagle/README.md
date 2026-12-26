# Eagle 操作指引与审片

> **状态说明：可选外部连接器（Optional External Connector）**
> 本插件已从 `moon.plugins.json` 默认主干 `backends` 移至 `optionalBackends`，不随默认平台主干自动构建或装配；需要对接本机 Eagle 图库时可按需手动构建与启用。

Agent 可直接使用本机 Eagle API、自编脚本或选用插件工具。操作前先确认库、素材 ID、用户授权和变更范围，保护原件，保留原有相册、备注和标签。写入结果不明时先回读。指引仅供查阅，不能拦截 Agent 独立执行的命令。

## 按任务查阅

Moon 中使用 `read({})` 查看操作目录，使用 `read({operation:"eagle_help"})` 查看通用原则及主题目录，使用 `read({operation:"eagle_help",args:{topic:"import"}})` 查看导入注意事项。源码 CLI 支持 node cli.mjs --help 和 node cli.mjs --help organize。查阅指引无需运行 Eagle、Python 或 darktable。插件不自动向所有会话注入文档。

| 任务 | 相关主题 |
| --- | --- |
| 直接接入、定位素材 | [overview](guides/overview.md)、[api](guides/api.md)、[library](guides/library.md) |
| 照片比较和冲洗 | [review](guides/review.md)、[develop](guides/develop.md) |
| 导入、整理、归档 | [import](guides/import.md)、[organize](guides/organize.md)、[archive](guides/archive.md) |
| 故障与恢复 | [troubleshooting](guides/troubleshooting.md) |

## 可选的只读工具

Windows x64 下按需启动。Moon 关联本仓库后选择 Eagle 操作指引与审片。全部工具仅供 Moon 内置 Agent 使用，无工作台页面、常驻进程或外部 MCP 共享。使用预览时，图像会进入当前模型上下文。按需取图，先考虑当前模型和素材的隐私边界。

图库查询需要本机 Eagle Web API V2，预览还需 PATH 中的 python.exe（3.11+）及 Pillow 10.1+（支持 WebP）。基础预览不依赖 darktable。以下摄影工具独立可选，型号、参数和评分策略仅为特定实践。

- eagle_library({}) 返回当前库、目录和标签组。
- eagle_review({folderId, offset:0, limit:20, images:true}) 返回所选文件夹直属照片，按 nextOffset 翻页，每页 1–30 组。images=false 跳过预览。按 RAW 拍摄时间排序，无时间的组排在最后。编号只对当前排序有效，跨批次引用请使用库和文件 ID。
- same-name 表示同名 RAW 与 JPEG 各一份，只是候选配对。若两者都有相机或拍摄时间信息，机型冲突或时间相差超过 2 秒时按歧义处理。single 为单文件，ambiguous 为重名冲突，逐件展示。组内优先取 JPEG 的 Eagle 缩略图。missing 是不可读的编号，不代表废片。
- 连接失败、库切换或分页异常返回 isError。目录内容变化后从头读取。视觉判断由当前会话模型完成，缩略图不支持像素级对焦判断或 RAW 动态范围判断。

从本目录直接调用相同的操作，标准输出为 JSON，jpeg 为联系表的 Base64 字符串。

```powershell
node cli.mjs
node cli.mjs <folderId> 0 20 metadata
node cli.mjs <folderId> 0 20
```

目录查询只取库信息。审片通过本机 GET 请求读取素材元数据和缩略图路径，按 ID 和真实路径限制在当前库的素材缩略图内。联系表在内存生成。开启图像时，预览会进入当前模型上下文。插件不维护额外照片库或索引。
## JPEG 画质与同景比较

调用 eagle_quality({folderId, offset:0, limit:100}) 或 node cli.mjs <folderId> 0 100 quality。单批 1–500 组，慢盘建议减小批次。时间窗只在当前批内有效，分批时向前覆盖至少 60 秒，再按文件 ID 合并。库、目录和排序应保持一致。

仅在此操作中按目录成员 ID 和文件名定位 Eagle 管理的 JPG/JPEG，核对真实路径与字节数。只读缩小解码到长边不超过 960 像素，不上传 JPEG。缺少 JPEG、重名冲突、路径变化、解码失败均返回对应行的 error，不参加比较。未提供拍摄时间的 JPEG 只算画质。

- mean 和 center 为 0–255 灰度均值，中心区域取宽高各 60%。darkPct 为灰度 0–15 占比，brightPct 为 250–255 占比。不能据此认定 RAW 已剪切。
- detail 用中心区域两个尺度的模糊残差之比估算细节，仅在同景内作相对比较。背景纹理、噪点和锐化都可能提高此值。
- 在 60 秒内按画幅及 12×12 RGB 网格差异分组，组内任意两幅都需要相似。scene 为首张编号，pick 为组内按细节和极端明暗占比综合选择的参考帧。没有匹配时省略两字段。同景不代表重复，拍摄时间不同、视角变化大时可能漏组。
- 用 eagle_review 对照表情、动作、遮挡与剪影意图。判断只供审片，插件不设置星级、标签或回收状态。

## RAW 诊断与试渲染

需要 uv、Python 3.12 和脚本声明的依赖。插件只用 uv 离线模式。首次在本目录可用 uv run --with rawpy==0.25.1 --with pillow==11.3.0 --python 3.12 python -c "import rawpy, PIL" 准备缓存。使用本机 darktable-cli.exe（环境变量 DARKTABLE_CLI、PATH 或 Windows Program Files 下的 darktable/bin 依次查找）。开发时用的是 darktable 5.6.2 及自带的 Sony ZV-E10 样式。

- eagle_raw({folderId, ids}) 接收 1–150 个唯一 RAW ID。必须是当前文件夹中唯一同名的 RAW/JPEG 对。通过 Eagle 查询路径所属库和素材信息，校验真实路径与大小。配对失效时整批停止，解码错误在每项 error 标记。慢盘可减小批次。
- eagle_develop({folderId, id, ev}) 仅对 Sony ZV-E10 的 ARW 开放。ev 为曝光模块绝对值，范围 -2 到 5，非对机内 JPG 的相对增量。将 RAW 复制到独立临时目录，解析相机样式生成 XMP，隔离缓存和数据库，返回最大长边 1920 的 sRGB JPEG 与配方。校对输出中最后的曝光参数，失败不交付结果。任务退出时清理副本。调用方负责保存输出，插件不写回 Eagle。

从本目录使用 CLI，第一条命令的第三个位置参数为占位值。第二条返回的 jpeg 为 Base64，xmp 为可保存的 XML，args 中 $WORK 代表独立临时目录。重用配方时使用原版本和副本，原文件命名为 source.arw，传入 recipe.xmp。

```powershell
node cli.mjs FOLDER_ID RAW_ID1,RAW_ID2 0 raw
node cli.mjs FOLDER_ID RAW_ID 1.35 develop
```

分析对象为可见 Bayer 阵列，每个 2×2 块按通道黑白位归一化。anyHot / allHot 分别表示任一点 / 全部四点达到标称范围 99% 的块占比。weak 为块内峰值不超过 1/1024 的百分比，centerWeak 取中心宽高各 60%。medianPct、p99Pct 为块峰值分位数相对白位的百分比，p99Headroom 为 -log2(P99)，负值表示超过标称上限。噪声、压缩和机型会影响这些指标，不是可恢复档数。按 weak ≥ 10%、allHot ≥ 1%、anyHot ≥ 5%、p99Headroom ≥ 3 的顺序给出互斥提示，其他为常规调整。保留与否仍需看直出、试渲染和内容。

## 自动迭代与评选

eagle_iterate({ folderId, id, ev, intent }) 以一张 Sony ZV-E10 RAW 为单位，ev 是起始曝光设置。按顺序返回相机 JPG 缩小版、Sony 相机样式、柔和 Filmic、Sigmoid 四张图，以及 versions 中的参数和 XMP。CLI 的 images 与 versions 同序。复用上一轮配方时传入对应曝光值。

```powershell
node cli.mjs FOLDER_ID RAW_ID 1.35 iterate portrait
```

每次迭代固定一份 RAW 与直出副本，分轮隔离渲染。第一版应用 Sony 样式。第二版关闭局部对比和色彩平衡 RGB。第三版保留这两项关闭状态，以 Sigmoid 替代 Filmic RGB。插件读取上一版中心亮度和近白比例，单步曝光修正限制在 ±0.65 EV，曝光模块绝对值限制在 -2 至 5 EV。导出后读取嵌入的历史，核对曝光、色调映射和两个样式模块。个别版本失败时停止，不替代缺图。

技术分按中心亮度、反差和近黑近白占比估算，不能识别人脸、噪点或情绪。会话视觉模型查看四张图，再调用 eagle_evaluate({ id, intent, reviews })。CLI 使用 node cli.mjs --evaluate 从 stdin 读取同一 JSON。reviews 依次提供 camera、sony、soft、sigmoid 四个对象，每个包含 subject、color、detail、mood 四个 1–5 的整数分及 reason。评价主体、色彩、细节与噪点、氛围，1 表示明显影响观看，3 表示可用但有取舍，5 表示很适合该照片。以下为默认主观权重，可由评审依据具体意图选择模式。

| intent | 主体 | 色彩 | 细节 | 氛围 |
| --- | ---: | ---: | ---: | ---: |
| portrait | 35 | 30 | 15 | 20 |
| highlights | 25 | 20 | 40 | 15 |
| night | 25 | 15 | 20 | 40 |

两项工具均不写入 Eagle。技术分不参与视觉排名，最高分相同时按图序优先，前两版分差小于 0.25 标记 closeCall。调用方保存返回结果，包含各版参数、分项评价、排名及选择依据。

## 历史任务参考脚本（仅源码 CLI）

以下批处理、归档和整理是特定任务的参考实现，保留原有文件名和调用路径。发布清单仅打包指引、只读工具和所需的 sheet、quality、raw、develop 四个 Python 文件。导入和整理会真实修改当前图库，运行前核对计划和备份。不要并发操作同一工作目录或同期修改目标素材。

新批次分别记录 RAW、直出、实际输入和成片的摘要。旧批次缺少校验字段时请保留原目录，另建工作目录重新生成。任务异常时保留现有文件核对，不覆盖缺失回执的成片。若 pending-import.json 仍列有未查到的来源，停止重发，人工检查库、索引与请求处理状态，确认未入库并已结束后再清除对应待确认项。

### 本地批量后期与选片

沿用独立 CLI 模式。以下命令从源码目录调用，不向 Moon 只读工具授予写库能力。运行环境为 Windows、Python 3.12+、Pillow、uv、darktable 5.6.2。finish.py 的内联脚本声明了 OpenCV 等依赖。第一次运行可用 uv run --script 解析依赖，已有缓存时可用 --offline。将每次任务放进独立的输出目录。目录中包含私人照片和路径，勿提交。

1. python -B batch.py 质量表.csv 输出目录 读取本次 ZV-E10 审片清单（文件名、编号、ARW ID、JPG ID、内容、中心亮度、近白%），仅处理清单中的唯一编号和素材对，核对库内配对。默认根据内容和亮度选择风格与曝光。可用 --recipes recipes.json 按 ARW ID 指定 [曝光EV, 风格]，风格为 sony、soft 或 sigmoid。只对临时副本运行，renders 中保存 JPG、XMP 和 JSON，按编号与来源断点续跑。
2. uv run --script finish.py 输出目录 逐张计划.json 应用逐张裁切、羽化椭圆提亮、降噪和模糊，photos 中存放无 EXIF 的 JPEG 和回执。计划是对象数组，字段 key 为四位起的编号，name 为原名，tier、reason、privacy、scene、date、tags 分别记录建议、理由、公开检查、事件、时间与候选标签。edit 支持 camera 选直出、crop 归一化左上右下、local 裁后归一化椭圆中心及半径和亮度偏移、lift 中暗调提亮、denoise 色度降噪强度 1 或 2、mono 黑白、blur 裁后归一化矩形列表。核对裁后画面再决定是否适合公开。
3. python -B report.py 输出目录 对照每张回执检查文件摘要、尺寸及元数据，生成本地图库和 CSV。分级记录视觉判断，不自动上传或发布。
4. python -B import_album.py 输出目录 --library 库绝对路径 --parent 父目录ID --album 新相册名 通过 Eagle Web API V2 创建或复用子目录，按 photos 中的回执逐件导入。导入前需要先与原库和备份做内容去重。此命令会写入当前库，不能用于只读选片。按来源摘要查询已导入项，检查文件夹和文件摘要，生成 imported.json。导入状态不明则停止，先核对库内记录再继续。不会改动、回收或删除原件。

### 历史照片归档

先用 archive_inventory.py 源目录 输出目录/source.jsonl 生成来源清单。续扫会重新计算完整摘要，保留最新扫描结果。已生成归档计划后来源发生变化时需另建工作目录。准备同一 Eagle 库的 eagle-index.jsonl 快照，每行包含 id、name、ext、size 与完整 sha256。解包照片应在隔离目录另建清单。
用 uv run --script archive.py 输出目录 --select 相对目录名... 追加计划，可另选 --ledger archives.jsonl 或 --camera-only 过滤无相机信息且无配对的图片。只对完整扫描的目录执行。按同目录同名 ARW 与直出组成拍摄组，以直出完整摘要去重，不推断两个 RAW 文件字节相同。独立 RAW 会提示 unpaired，需另行处理。
用 uv run --script archive.py 输出目录 --process 分批制作网络尺寸 JPEG，--first 与 --last 为含端点序号。按亮度和 ISO 决定是否需要 RAW 冲洗、暗部提亮和降噪。归档级成片未通过公开审片。最后才执行上述 import_album.py。原片和压缩包均需保留，归档 JPEG 不能替代 RAW。

用 python -B archive_report.py 输出目录 --library 库绝对路径 复核当前库的素材、文件夹和来源标记，汇总为归档清单.csv。可选的 archives.json 将解包目录名映射到原压缩包路径。归档清单逐文件列出，配对 RAW 和 JPG 可能指向同一素材。

### 在 Eagle 内整理已有照片

本地命令 organize.py 只对明确指定的库和顶层照片文件夹生效，保留原始图像，不调用回收接口。相册是普通文件夹，按 ID 添加多重归属，同一成片只导入一次。命令分两步，均会写入 Eagle。

1. python -B organize.py 工作目录 --library 库路径 --parent 照片文件夹ID --import-finished 读取 publication 的逐张回执，将 JPEG 导入「后期成片」，用原 RAW ID 做幂等标记。首次保留 organize/before.json，导入后保存 published.json。每批核对文件摘要、归属和素材身份。
2. python -B organize.py 工作目录 --library 库路径 --parent 照片文件夹ID --apply 应用已审阅的 organize/curation.json。按 Eagle ID 提供 date、scene、tags、folders 和 link，原片 link 指向成片，成片 link 为空。note 可选，追加到备注。retireReview 仅撤回本批成片的原片待复核标记。历史成片须匹配 backup/imported.json 的来源摘要。计划必须覆盖全部历史成片及 publication 的三种文件。任一缺项会停止，不能混用其他批次的快照。

仅适用于本工具创建的「历史照片 · 成片」目录迁移。复用其子目录作为年份与事件目录，原归属由快照和入库回执保留。来源目录名不参与内容分类。合并其他标签、相册和备注，执行期间避免同时更改同批素材的元数据。中断后用相同清单恢复。执行结束从当前库逐条重新核对，并保存 assignments.json、result.json 和 backup/organized-folders.json。后续新照片另建工作目录，避免覆盖已迁移批次。
