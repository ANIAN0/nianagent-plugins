"""Reconcile physical sources, paired exposures, and verified Eagle imports."""
import argparse
import csv
import json
from collections import Counter
from pathlib import Path
from batch import inventory, source as item_path, digest
from import_album import check_library, identify


def read(path):
    with path.open(encoding="utf8") as f:
        for line in f:
            yield json.loads(line)


def audit(root, library):
    check_library(library)
    current = inventory()
    check_library(library)
    plans = {r["key"]: r for r in read(root / "planned.jsonl")}
    receipts = json.loads((root / "imported.json").read_text(encoding="utf8"))
    by_source = {r["source"]: r for r in receipts}
    if len(by_source) != len(receipts) or len({r["id"] for r in receipts}) != len(receipts):
        raise ValueError("重复的入库回执")
    migration = root / 'organized-folders.json'
    organized = json.loads(migration.read_text(encoding='utf8')) if migration.exists() else {}
    for record in receipts:
        item = current[record["id"]]
        if (not set(organized.get(record["id"], [record["folder"]])).issubset(item["folders"]) or record["name"] != item["name"]
                or identify(current,"source-sha256="+record["source"])!=item or digest(item_path(library,item))!=record["sha256"]):
            raise ValueError("入库后发生变化 " + record["id"])
    old = {r["id"]: r for r in read(root / "eagle-index.jsonl")}
    source = {}
    for name in ("source.jsonl", "archives.jsonl"):
        if (root / name).exists():
            for r in read(root / name):
                source[r["path"]] = r
    links = {}
    for r in read(root / "resolutions.jsonl"):
        if r["path"] in links or r["path"] not in source:
            raise ValueError("来源记录不一致 " + r["path"])
        if not r.get("sha256") or r["sha256"]!=source[r["path"]].get("sha256"):
            raise ValueError("已登记来源变化 "+r["path"])
        links[r["path"]] = r
    origins = root / "archives.json"
    archives = json.loads(origins.read_text(encoding="utf8")) if origins.exists() else {}
    count = Counter()
    with (root / "归档清单.csv").open("w", encoding="utf-8-sig", newline="") as f:
        out = csv.writer(f)
        out.writerow(["原始位置或压缩包", "来源目录", "文件", "拍摄时间", "处理结果", "配对RAW", "Eagle ID", "入库名称", "成片或已有文件 SHA256"])
        for path, row in source.items():
            ref = links.get(path)
            record = {}
            if not ref:
                status = "读取失败" if row.get("error") else "缺少拍摄信息" if not row.get("camera") and row["ext"] != ".arw" else "未处理"
            elif ref["decision"] == "existing":
                record = old[ref["ref"]]
                if record["id"] not in current or digest(item_path(library,current[record["id"]]))!=record["sha256"]:
                    raise ValueError("原库记录变化 " + record["id"])
                status = "原库已有"
            else:
                plan = plans[ref["ref"]]
                record = by_source.get(plan["sha256"], {})
                status = ("新增" if ref["decision"] == "new" else "备份重复") if record else "等待导入"
            count[status] += 1
            out.writerow([archives.get(row.get("folder"),path), row.get("folder"), Path(path).name, row.get("date"), status,
                          "是" if ref and ref["paired"] else "", record.get("id"), record.get("name"), record.get("sha256")])
    print(len(source), len(plans), len(receipts), dict(count))
    if set(by_source) != {r["sha256"] for r in plans.values()} or any(count[k] for k in ("读取失败","未处理","等待导入")):
        raise ValueError("归档尚有未处理项")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--library", type=Path, required=True)
    args = parser.parse_args()
    audit(args.root.resolve(), args.library.resolve())
