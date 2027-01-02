"""Drive the JS verifier with real completed Hardwire plans. Optional native round trips via KICAD_CLI."""
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from hardwire import wiring, boards


def fixtures():
    cases = {}
    folders = [ROOT / 'examples']
    if os.environ.get('SHOWCASES'):
        show = Path(os.environ['SHOWCASES']).resolve()
        assert len(list(show.glob('*/wiring.json'))) >= 6
        folders.append(show)
    for folder in folders:
        for path in sorted(folder.rglob('wiring.json')):
            raw = json.loads(path.read_bytes())
            plan, errors = wiring.complete(raw)
            assert not errors, errors
            issues = wiring.check(plan)
            assert not [p for p in issues if p['level'] != 'warning'], issues
            cases['-'.join(path.parent.relative_to(folder).parts)] = [plan, raw, issues]
    assert len(cases) >= 8

    def add(name, parts, wires=()):
        raw = dict(schema='hardwire-wiring/1', title=name, parts=parts,
                   wires=[{"from": a, "to": b} for a, b in wires])
        plan, errors = wiring.complete(raw)
        assert not errors, errors
        cases[name] = [plan, raw, []]

    # Firmware manifests name functions, not physical connector layouts. Exercise every board;
    # for manifest-only boards use the two explicitly identified default I2C signals as a custom header.
    board_rows = []
    for ident, b in boards.all().items():
        if ident == b['chip']:
            continue
        if ident in wiring.TYPES:
            row = dict(id=ident, type=ident)
        else:
            names = [b['pins'][k].split()[0] for k in ('I2C SDA', 'I2C SCL')]
            row = dict(id=ident, type='board', name=b['name'], pins=[p+' io' for p in names])
        board_rows.append(row)
    assert len(board_rows) >= 83
    for i in range(0, len(board_rows), 42):
        add('manifest-'+str(i), board_rows[i:i+42])
    types = []
    for i, (key, t) in enumerate(wiring.TYPES.items()):
        item = dict(id=f'p{i}', type=key)
        if t.get('own'):
            item.update(name='Δ "meter" \\ µΩ', pins=['IN in','P0.13 io','GND ground','GND ground','NC none'])
        if key in ('zener', 'lm317'): # they have no usual voltage
            item['volts'] = 3.3
        types.append(item)
    assert len(types) >= 103
    for i in range(0, len(types), 52):
        add('catalog-'+str(i), types[i:i+52])
    add('bridges', [dict(id='bb',type='breadboard'), dict(id='mini',type='breadboard-mini'),
                    dict(id='a',type='pico'),dict(id='b',type='pico2'),
                    dict(id='r',type='resistor',value='4.7k',on='bb:3t.j'),
                    dict(id='c',type='capacitor',value='22uF',on='mini:2b.a'),
                    dict(id='custom',type='chip',name='Ω',pins=['P0.13 io','P0.14 io','GND ground','VCC power'])],
        [('a:3V3','bb:tp.2'),('bb:tp','bb:3t.i'),('bb:7t','custom:P0.13'),('a:GND.2','bb:tn'),
         ('bb:tn.1','custom:GND'),('b:3V3','mini:2b.d'),('b:GND','mini:3b'),('a:GP4','b:GP4')])
    add('qwiic', [dict(id='mcu',type='board',name='Board',pins=['3V3 supply','GND ground','SDA io','SCL io'],gives={'3V3': 3.3},qwiic=1),
                  dict(id='sht',type='sht40-stemma-qt'),dict(id='co2',type='module',name='SCD41',qwiic=2)],
        [(f'{a}:QWIIC_{pin}', f'{b}:QWIIC_{pin}') for a, b in (('mcu','sht'),('sht','co2')) for pin in ('GND','3V3','SDA','SCL')])
    add('large', [dict(id=f'm{i}',type='board',name=f'Rack {i}',pins=[f'S{j} io' for j in range(120)]) for i in range(12)],
        [(f'm{i}:S{j}', f'm{i+1}:S{j}') for j in range(45) for i in range(11)])
    return cases


def test_export():
    subprocess.run(['node', 'tests/test_kicad.mjs', '--stdin'], input=json.dumps(fixtures()), text=True, cwd=ROOT, check=True)


if __name__ == '__main__':
    if '--fixtures' in sys.argv:
        print(json.dumps(fixtures()))
    else:
        test_export()
