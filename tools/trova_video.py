# Cerca su YouTube un video incorporabile per ogni canzone di canzoni.tsv
# e scrive app/canzoni.js. Uso: python3 tools/trova_video.py
import json, re, sys, urllib.parse, urllib.request, concurrent.futures as cf
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
UA = {"User-Agent": "Mozilla/5.0", "Accept-Language": "it-IT,it;q=0.9"}

def get(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception:
        return 0, ""

def find(row):
    artist, title, year = row
    q = urllib.parse.quote_plus(f"{artist} {title}")
    _, html = get(f"https://www.youtube.com/results?search_query={q}")
    ids = list(dict.fromkeys(re.findall(r'"videoId":"([\w-]{11})"', html)))[:6]
    for vid in ids:
        st, body = get(f"https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v={vid}")
        if st == 200:
            return {"artista": artist, "titolo": title, "anno": int(year), "yt": vid,
                    "_ytTitle": json.loads(body).get("title", "")}
    return {"artista": artist, "titolo": title, "anno": int(year), "yt": None, "_ytTitle": ""}

rows = [l.split("\t") for l in (ROOT/"tools/canzoni.tsv").read_text().strip().splitlines()]
with cf.ThreadPoolExecutor(6) as ex:
    out = list(ex.map(find, rows))
(ROOT/"tools/controllo.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
ok = [{k: v for k, v in s.items() if not k.startswith("_")} for s in out if s["yt"]]
(ROOT/"app/canzoni.js").write_text(
    "// Elenco canzoni: artista, titolo, anno di uscita, id del video YouTube.\n"
    "// Per aggiungerne una copia una riga e cambia i valori (l'id è la parte dopo v= nel link).\n"
    "window.CANZONI = [\n" + ",\n".join("  " + json.dumps(s, ensure_ascii=False) for s in ok) + "\n];\n")
print(len(ok), "trovate su", len(rows))
for s in out:
    print(s["anno"], "|", s["artista"], "-", s["titolo"], "=>", s["_ytTitle"])
