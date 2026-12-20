# 审片与连拍比较

eagle_review 可先用 images=false 获取清单，按 nextOffset 翻页。编号只对本次排序有效。missing 只表示预览不可读。缩略图不能确认像素级对焦。RAW 与 JPEG 同名仅是线索，复核设备、拍摄时间和画面，冲突或多候选时分开处理。

eagle_quality 的 scene 和 pick 只在本批有效，跨页向前重叠至少 60 秒并按素材 ID 合并。噪点、背景纹理会影响细节分。结合动作、表情、遮挡、构图和拍摄意图复核，不按指标删除。eagle_raw 辅助检查高光和暗部，不能判断焦点。
