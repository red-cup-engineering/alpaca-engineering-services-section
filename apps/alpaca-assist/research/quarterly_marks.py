"""Reproducible disclosure-lag test of a single US equity momentum hypothesis."""
import argparse
from datetime import date, datetime
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
from statistics import mean
from time import sleep
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent
SERIES = 'S000002848'
HURDLE = Decimal('1.005')
LIMIT = 24000000


def required(ok, reason):
    if not ok:
        raise ValueError(reason)


def holdings(raw, source):
    required(sha256(raw).hexdigest() == source['sha256'], 'changed source')
    required(b'<!DOCTYPE' not in raw and b'<!ENTITY' not in raw, 'unsupported XML')
    root = ET.fromstring(raw)
    for tag, expected in [('submissionType','NPORT-P'), ('seriesId',SERIES),
                          ('repPdDate',source['period']), ('cik','0000036405')]:
        values = {e.text for e in root.iterfind('.//{*}' + tag)}
        required(values == {expected}, 'incorrect scope ' + tag)
    marks, ambiguous = {}, set()
    holdings = root.findall('.//{*}invstOrSec')
    for row in holdings:
        fields = {item.tag.split('}')[-1]: item.text for item in row}
        if any(fields.get(k) != v for k,v in {
            'assetCat':'EC', 'payoffProfile':'Long', 'curCd':'USD', 'units':'NS',
            'isRestrictedSec':'N', 'fairValLevel':'1', 'invCountry':'US'
        }.items()):
            continue
        key = fields.get('cusip','')
        if len(key) != 9 or not key.isalnum() or key == '000000000':
            continue
        if key in marks:
            ambiguous.add(key)
            continue
        shares, value = Decimal(fields['balance']), Decimal(fields['valUSD'])
        if shares.is_finite() and value.is_finite() and shares > 0 and value > 0:
            marks[key] = value / shares
    for key in ambiguous:
        del marks[key]
    required(len(marks) >= 1000, 'unexpected holdings coverage')
    return marks


def acceptable(ratio):
    # The fund does not supply a total-return series or split adjustments.
    # Large moves could be genuine. Do not silently drop them from outcomes.
    return Decimal('0.5') < ratio < Decimal('2')


def select(old, recent):
    ranks = [(mark / old[key], key) for key,mark in recent.items()
             if key in old and acceptable(mark / old[key])]
    ranks.sort()
    required(len(ranks) >= 10, 'insufficient universe')
    return [k for _,k in ranks], [k for _,k in ranks[-(len(ranks)//10):]]


def score(keys, opening, closing):
    wins = missing = extreme = 0
    for key in keys:
        if key not in opening or key not in closing:
            missing += 1
            continue
        ratio = closing[key] / opening[key]
        if not acceptable(ratio):
            extreme += 1
        elif ratio > HURDLE:
            wins += 1
    n = len(keys)
    return dict(count=n, wins=wins, missing=missing, extreme=extreme,
                lower=wins/n, upper=(wins+missing+extreme)/n)


def evaluate(sources, panels):
    required(len(sources) == len(panels) >= 4, 'insufficient reports')
    dates = [date.fromisoformat(r['period']) for r in sources]
    accepted = [datetime.fromisoformat(r['accepted'].replace('Z','+00:00')).date() for r in sources]
    for i,d in enumerate(dates):
        required(d < accepted[i] and (i == 0 or 80 <= (d-dates[i-1]).days <= 100), 'invalid reporting clock')
    periods = []
    for i in range(2,len(sources)-1):
        required(max(accepted[i-2:i]) < dates[i], 'lookahead')
        # Entry and outcome files are never passed into selection.
        universe, chosen = select(panels[i-2],panels[i-1])
        base = score(universe,panels[i],panels[i+1])
        test = score(chosen,panels[i],panels[i+1])
        # Selection is a subset of the benchmark. The unknown outcome of
        # one position must take the same value in both portfolios.
        others = score(sorted(set(universe) - set(chosen)),panels[i],panels[i+1])
        weight = len(chosen) / len(universe)
        periods.append(dict(start=sources[i]['period'], end=sources[i+1]['period'],
                            signal=sources[i-1]['accession'], available=sources[i-1]['accepted'],
                            universe=base, selected=test, low=(1-weight)*(test['lower']-others['upper']),
                            high=(1-weight)*(test['upper']-others['lower'])))
    return dict(series=SERIES, hypothesis='Prior-quarter top decile with one reporting quarter of lag',
                hurdle=0.005, sources=sources, sizes=[len(p) for p in panels], periods=periods,
                meanLow=mean(p['low'] for p in periods), meanHigh=mean(p['high'] for p in periods),
                positive=sum(p['low'] > 0 for p in periods), negative=sum(p['high'] < 0 for p in periods),
                orderAuthority=False)


def run(directory, download):
    sources = json.loads((ROOT / 'holdings-sources.json').read_text())
    panels = []
    for source in sources:
        acc = source['accession']
        path = directory / (acc + '.xml')
        if not path.exists() and download:
            url = 'https://www.sec.gov/Archives/edgar/data/36405/' + acc.replace('-','') + '/primary_doc.xml'
            sleep(0.5)
            with urlopen(Request(url, headers={'User-Agent':'561 Group ASSIST ops@561.group'}), timeout=45) as response:
                raw = response.read(LIMIT + 1)
            required(len(raw) <= LIMIT and sha256(raw).hexdigest() == source['sha256'], 'unverified disclosure')
            path.write_bytes(raw)
        panels.append(holdings(path.read_bytes(),source))
    return evaluate(sources, panels)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--download', action='store_true')
    parser.add_argument('--write', action='store_true')
    args = parser.parse_args()
    args.directory.mkdir(parents=True,exist_ok=True)
    output = run(args.directory,args.download)
    dest = ROOT / 'quarterly-marks.json'
    if args.write:
        dest.write_text(json.dumps(output,indent=2,allow_nan=False)+'\n')
    else:
        required(output == json.loads(dest.read_text()), 'replay differs')
    print({k:v for k,v in output.items() if k not in ('periods','sources')})
