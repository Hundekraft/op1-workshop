# Master EQ over MIDI: CC 90 / 91 / 92

`hundekraft-eq-cc-90-92.patch` maps three CCs on the PARAM channel to the stock master EQ (mixer T2), using the OP-1 Field's numbers:

| CC | Mixer knob |
| --- | --- |
| 90 | EQ low (blue) |
| 91 | EQ mid (green) |
| 92 | EQ high (white) |

CC 93 is not mapped: the Field uses it for mode select, and the OP-1's L1 master EQ reads only the three band words, so the EQ amount (orange) knob has no word of its own to write.

## Behaviour

Same data path as the track volume and pan CCs: a value of 0–127 is scaled over the knob's stock range (`MIX_RANGE(8..10)`) into the live word at `0xFF8017CC + k`, which the L1 master EQ and the EQ screen read every block. No master-controller save mark is set, as with volume and pan. Knob turns on the device are sent back on the same CCs, at most 8 messages per poll, like every other PARAM target.

## Applies to

hundekraft 3.3.2 and 3.3.3 (`ext/kennel/synth_sdk/kennel/kn_mx.c` and `kn_mx.h` are identical in both). Two files change.

## Apply and build

```
tar xf source/hundekraft-3.3.3-source.tar.gz
cd hundekraft-3.3.3-source
patch -p1 < ../source/hundekraft-eq-cc-90-92.patch
python3 build.py --verify        # "changed": kn_mx.c, kn_mx.h
```

Then build as the bundle's `README.md` describes (`python3 build.py --firmware <op1_246.op1> --toolchain <dir> --binutils <dir>`, Blackfin GCC 13.3.0 and binutils 2.42). A patched build has no reference hash in `expected.json`; compare it with an unpatched build from the same toolchain instead.

## Test on the OP-1

1. Workshop → Firmware → Upload: install the built `.bin`.
2. Turn PARAM CH on.
3. Send CC 90, 91 and 92 on the PARAM channel (for example from a Squarp Hapax).
4. Open the mixer's EQ page: the low, mid and high knobs follow the CCs, and the sound changes with them. Turning the knobs sends the same CCs back.
