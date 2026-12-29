import csv
import json


def stamp(t):
    seconds, ms = divmod(round(t * 1000), 1000)
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02},{ms:03}"


def write_files(path, cues):
    path.write_text(json.dumps(cues, ensure_ascii=False, indent=2))

    def csv_text(value):
        return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value

    with (
        path.with_suffix(".srt").open("w") as f,
        path.with_suffix(".csv").open("w", encoding="utf-8-sig", newline="") as cf,
    ):
        writer = csv.writer(cf)
        writer.writerow(["字幕序号", "点亮时间", "关键词", "字幕原句"])
        for n, c in enumerate((x for x in cues if x.get("mode") != "intentional_none"), 1):
            f.write(f"{n}\n{stamp(c['start'])} --> {stamp(c['end'])}\n{c['text']}\n\n")
            for k in c["keys"]:
                writer.writerow([n, stamp(k["start"]), csv_text(k["word"]), csv_text(c["text"])])
