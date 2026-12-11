#!/usr/bin/env python3
"""Build data/airports.tsv (IATA, lat, lon, city, country) from OurAirports. Stdlib only."""
import csv, io, os, urllib.request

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
        best[iata] = (rank, r["latitude_deg"], r["longitude_deg"], city, r["iso_country"])
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "airports.tsv")
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        for iata in sorted(best):
            _, lat, lon, city, cc = best[iata]
            city = city.replace("\t", " ").replace("\n", " ")
            f.write(f"{iata}\t{lat}\t{lon}\t{city}\t{cc}\n")
    print(len(best), "airports")

if __name__ == "__main__":
    main()
