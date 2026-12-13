#!/usr/bin/env python3
"""Build data/airports.tsv (IATA, lat, lon, city, country) from OurAirports. Stdlib only.
--search: instead write only data/airport_search.tsv (IATA, size rank 1-4, airport name) for the codes already in
airports.tsv, for the "My data" airport search; airports.tsv (and so every distance) stays as it is."""
import csv, io, os, sys, urllib.request

URL = "https://davidmegginson.github.io/ourairports-data/airports.csv"
RANK = {"large_airport": 4, "medium_airport": 3, "small_airport": 2, "seaplane_base": 1}

def main():
    raw = urllib.request.urlopen(URL, timeout=60).read().decode("utf-8")
    best = {}
    for r in csv.DictReader(io.StringIO(raw)):
        iata = (r.get("iata_code") or "").strip().upper()
        rank = RANK.get(r.get("type"), 0)
        if len(iata) != 3 or not iata.isalpha() or not rank:
            continue
        if iata in best and best[iata][0] >= rank:
            continue
        city = (r.get("municipality") or r.get("name") or "").strip()
        best[iata] = (rank, r["latitude_deg"], r["longitude_deg"], city, r["iso_country"], (r.get("name") or "").strip())
    data = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
    if "--search" in sys.argv:
        have = [l.split("\t", 1)[0] for l in open(os.path.join(data, "airports.tsv"), encoding="utf-8")]
        with open(os.path.join(data, "airport_search.tsv"), "w", encoding="utf-8", newline="\n") as f:
            for iata in have:
                rank, name = (best[iata][0], best[iata][5]) if iata in best else (1, "")
                f.write(f"{iata}\t{rank}\t{name.replace(chr(9), ' ').replace(chr(10), ' ')}\n")
        print(len(have), "airports in airport_search.tsv")
        return
    out = os.path.join(data, "airports.tsv")
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        for iata in sorted(best):
            _, lat, lon, city, cc, _ = best[iata]
            city = city.replace("\t", " ").replace("\n", " ")
            f.write(f"{iata}\t{lat}\t{lon}\t{city}\t{cc}\n")
    print(len(best), "airports")

if __name__ == "__main__":
    main()
