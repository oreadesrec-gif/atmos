#!/usr/bin/env python3
"""Génère src/hrtf-data.js à partir de SADIE II, sujet D1 (Neumann KU100).

Source : D1_48K_24bit_256tap_FIR_SOFA.sofa (University of York, Apache 2.0)
https://sofacoustics.org/data/database/sadie/

Traitements : égalisation champ diffus (la coloration moyenne est retirée),
graves recalés sous 120 Hz, puissance diffuse totale des deux oreilles = 1.
"""
import base64, json, sys
import h5py, numpy as np

f = h5py.File(sys.argv[1])
pos, ir, fs = f['SourcePosition'][:], f['Data.IR'][:], 48000
N, F = 256, 2048
freq = np.fft.rfftfreq(F, 1 / fs)
H = np.fft.rfft(ir, F)

vec = lambda az, el: np.stack([np.cos(np.radians(el)) * np.cos(np.radians(az)),
                               np.cos(np.radians(el)) * np.sin(np.radians(az)), np.sin(np.radians(el))], -1)
V = vec(pos[:, 0], pos[:, 1])

# Moyenne sphérique uniforme : plus proche mesure de chaque point d'une spirale de Fibonacci.
k = np.arange(3000)
fib = vec(np.degrees(k * np.pi * (3 - 5 ** .5)), np.degrees(np.arcsin(1 - 2 * (k + .5) / len(k))))
idx = np.array([np.argmax(V @ v) for v in fib])
P = np.mean(np.abs(H[idx]) ** 2, axis=(0, 1))

# Lissage au tiers d'octave puis filtre inverse à phase minimale (correction limitée à ±12 dB).
S = np.array([P[(freq >= c / 2 ** (1 / 6)) & (freq <= c * 2 ** (1 / 6))].mean() if c > 60 else 0 for c in freq])
S[freq <= 60] = S[freq > 60][0]
S[freq > 18000] = S[np.argmin(abs(freq - 18000))]
ref = np.exp(np.mean(np.log(S[(freq > 200) & (freq < 10000)])))
mag = np.clip((S / ref) ** -.5, 10 ** (-12 / 20), 10 ** (12 / 20))
cep = np.fft.irfft(np.log(mag), F)
cep[1:F // 2] *= 2
cep[F // 2 + 1:] = 0
H = H * np.exp(np.fft.rfft(cep, F))

# Sous 120 Hz la mesure n'est plus fiable : niveau commun aux deux oreilles, retard conservé.
h = np.fft.irfft(H, F)[:, :, :N]
h *= np.r_[np.ones(N - 32), .5 + .5 * np.cos(np.pi * np.arange(32) / 32)]
G = np.fft.rfft(h, F)
band = (freq >= 120) & (freq <= 250)
lvl = np.sqrt(np.mean(np.abs(G[:, :, band]) ** 2, axis=(1, 2), keepdims=True))
i = np.argmin(abs(freq - 120))
gd = -np.angle(G[:, :, i:i + 1]) / (2 * np.pi * freq[i])
x = np.clip((freq - 60) / 60, 0, 1)
low = lvl * np.exp(-2j * np.pi * freq * gd)
h = np.fft.irfft(G * x + low * (1 - x), F)[:, :, :N]
h *= np.r_[np.ones(N - 32), .5 + .5 * np.cos(np.pi * np.arange(32) / 32)]

# Normalisation en puissance diffuse, pondérée bruit rose de 100 Hz à 10 kHz.
G = np.abs(np.fft.rfft(h, F)) ** 2
w = np.where((freq >= 100) & (freq <= 10000), 1 / np.maximum(freq, 1), 0)
h /= np.sqrt(np.sum(np.mean(G[idx].sum(1), 0) * w) / w.sum())

grid = [(a, e) for e in (-30, -15, 0, 15, 30, 45) for a in np.arange(-180, 180, 7.5)]
grid += [(a, 60) for a in range(-180, 180, 15)] + [(a, 75) for a in range(-180, 180, 30)] + [(0, 90)]
sel = [int(np.argmax(V @ vec(np.float64(a), np.float64(e)))) for a, e in grid]
err = max(np.degrees(np.arccos(np.clip(V[s] @ vec(np.float64(a), np.float64(e)), -1, 1))) for s, (a, e) in zip(sel, grid))
out = h[sel]
scale = np.abs(out).max()
onset = float(np.mean(np.argmax(np.abs(out) > .3 * np.abs(out).max(-1, keepdims=True), -1)))
q = np.round(out / scale * 32767).astype('<i2')
print(f'{len(grid)} directions, écart max {err:.1f}°, échelle {scale:.3f}, attaque moyenne {onset:.1f}', file=sys.stderr)
e = 10 * np.log10(np.sum((np.abs(np.fft.rfft(out, F)) ** 2).sum(1) * w, -1) / w.sum())
for a in ((0, 0), (30, 0), (90, 0), (135, 0), (180, 0), (45, 45)):
    j = min(range(len(grid)), key=lambda n: abs(grid[n][0] - a[0]) + abs(grid[n][1] - a[1]))
    print(a, f'{e[j]:+.2f} dB', file=sys.stderr)
print('// Généré par tools/build-hrtf.py — ne pas modifier.')
print('// HRIR : SADIE II (sujet D1, Neumann KU100), University of York, licence Apache 2.0 ; voir NOTICE.')
print('export default ' + json.dumps({
    'taps': N, 'sampleRate': fs, 'scale': float(scale), 'onset': round(onset),
    'dirs': [[float(a), float(e)] for a, e in grid], 'data': base64.b64encode(q.tobytes()).decode()}) + ';')
