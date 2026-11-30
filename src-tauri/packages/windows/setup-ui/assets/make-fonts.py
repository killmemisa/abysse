#!/usr/bin/env python3
"""Rebuilds the Inter files the setup window embeds, from the variable font the app ships.

    pip install fonttools brotli
    python make-fonts.py <desktop/node_modules/inter-ui/variable/InterVariable.woff2>

Two static instances, unhinted, with the Latin and Cyrillic the window can show. A path with other
characters falls back to a system font through DirectWrite. Inter 4.1, SIL Open Font License 1.1, see
THIRD_PARTY_NOTICES.md.
"""
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

OUT = Path(__file__).resolve().parent
INSTANCES = {
    # The concept uses Inter's text cut at every size, the wordmark included.
    "Inter-Text-400.ttf": {"wght": 400, "opsz": 14},
    "Inter-Text-650.ttf": {"wght": 650, "opsz": 14},
}
UNICODES = (
    list(range(0x20, 0x7F))
    + list(range(0xA0, 0x100))
    + [0x401, 0x451]
    + list(range(0x410, 0x450))
    + [0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026, 0x2116, 0x2192, 0x2212, 0xAB, 0xBB]
)
FEATURES = ["kern", "liga", "calt", "ccmp", "locl", "mark", "mkmk", "tnum", "case"]


def build(source: Path) -> None:
    for name, axes in INSTANCES.items():
        font = TTFont(source)
        instance = instancer.instantiateVariableFont(font, axes, inplace=False, updateFontNames=False)
        options = subset.Options()
        options.layout_features = FEATURES
        options.hinting = False
        options.desubroutinize = True
        options.notdef_outline = True
        options.name_IDs = [0, 1, 2, 3, 4, 6, 13, 14]
        options.name_languages = [0x409]
        options.drop_tables += ["DSIG", "STAT", "MVAR", "HVAR", "avar", "fvar", "gvar"]
        subsetter = subset.Subsetter(options)
        subsetter.populate(unicodes=UNICODES)
        subsetter.subset(instance)
        family = "Abysse " + name[:-4].replace("-", " ")
        for record in instance["name"].names:
            if record.nameID in (1, 4, 16):
                record.string = family
            elif record.nameID == 6:
                record.string = family.replace(" ", "")
            elif record.nameID in (2, 17):
                record.string = "Regular"
        os2 = instance["OS/2"]
        os2.usWeightClass = 400
        os2.fsSelection = (os2.fsSelection & ~0x21) | 0x40
        instance["head"].macStyle = 0
        instance.flavor = None
        instance.save(OUT / name)
        print(name, (OUT / name).stat().st_size)


if __name__ == "__main__":
    build(Path(sys.argv[1]))
