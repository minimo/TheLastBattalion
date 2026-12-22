"""Use --props-only for the current renderer. Omit it to include archived unit studies.
Blender --background --factory-startup --python scripts/blender/export-all.py -- --props-only
"""
from pathlib import Path
import argparse
import sys
import bpy

parser = argparse.ArgumentParser()
parser.add_argument('--props-only', action='store_true', help='Export only the two banners and the arrow')
args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = Path(__file__).resolve().parent / 'export-unit.py'
# file, scene, output, visible triangle budgets for near and distant models
UNITS = [
    ('human-infantry', 'TLB Infantry Study', 'humanInfantry', 608, 120),
    ('human-pikeman', 'TLB Pikeman Study', 'humanPikeman', 654, 120),
    ('human-archer', 'TLB Archer Study', 'humanArcher', 538, 120),
    ('human-cavalry-textured', 'TLB Cavalry Study', 'humanCavalry', 744, 180),
    ('units', 'TLB Human Porter Study', 'humanPorter', 548, 120),
    ('units', 'TLB Human Engineer Study', 'humanEngineer', 565, 120),
    ('units', 'TLB Orc Infantry Study', 'orcInfantry', 612, 120),
    ('units', 'TLB Orc Pikeman Study', 'orcPikeman', 596, 120),
    ('units', 'TLB Orc Engineer Study', 'orcEngineer', 583, 120),
    ('units', 'TLB Goblin Archer Study', 'goblinArcher', 530, 120),
    ('units', 'TLB Goblin Porter Study', 'goblinPorter', 558, 120),
    ('units', 'TLB Wolf Rider Study', 'wolfRider', 777, 180),
]
PROPS = [
    ('units', 'TLB Banner Study', 'banner', 156, 0),
    ('units', 'TLB Monster Banner Study', 'monsterBanner', 240, 0),
    ('units', 'TLB Arrow Study', 'arrow', 60, 0),
]
for file, scene, output, budget, lod in (PROPS if args.props_only else UNITS + PROPS):
    bpy.ops.wm.open_mainfile(filepath=str(ROOT / 'assets/blender' / f'{file}.blend'))
    argv = ['--scene', scene, '--output', output, '--max-triangles', str(budget), '--lod-triangles', str(lod)]
    if not lod: argv.append('--prop')
    exec(compile(SCRIPT.read_text(), str(SCRIPT), 'exec'), {'__file__': str(SCRIPT), '__name__': '__main__', 'EXPORT_ARGV': argv})
