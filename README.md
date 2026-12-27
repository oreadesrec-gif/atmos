# Loudness Atmos

Mesure la loudness de plusieurs titres mixés en Dolby Atmos, en 5.1, 7.1.4 et binaural, et compare chaque titre à une cible (−18 LKFS et −1 dBTP par défaut).

## Utiliser

Ouvrir **`dist/atmos-loudness.html`** dans Chrome, Edge, Firefox ou Safari, puis déposer des fichiers ou un dossier. Rien à installer ; les masters sont lus sur place et ne quittent pas l'ordinateur.

| Fichier déposé | Ce qui est mesuré |
|---|---|
| ADM BWF Dolby Atmos | 5.1, 7.1.4, binaural estimé |
| WAV 7.1, 7.1.2, 7.1.4, 7.1.6, 9.1.6 | 5.1, 7.1.4, binaural estimé |
| WAV 5.1 | 5.1, binaural estimé |
| WAV stéréo (export binaural du Renderer) | mesure directe ; associé au master de même nom |

Les `.atmos` (DAMF) ne sont pas lus : les exporter en ADM BWF depuis le Renderer.

En ligne de commande : `node cli.mjs *.wav` (ajouter `--json` pour les données complètes).

## Écoute et moniteur

Le lecteur propose, pour chaque titre : l'export binaural du Dolby Atmos Renderer, celui d'Apple (Logic Pro), l'estimation binaurale, le stéréo Lo/Ro, le 5.1 et le 7.1.4 (si la sortie audio a assez de canaux). On passe de l'un à l'autre sans coupure, à loudness égale si on le souhaite. Le moniteur montre la position des objets et les niveaux de sortie, avec solo, coupures et export WAV du rendu.

Les moteurs de Dolby et d'Apple ne peuvent pas tourner dans l'appli. Pour les entendre, déposer leur export avec le master, sous le même nom de titre :

- `Titre_BIN.wav` : re-render BIN du Dolby Atmos Renderer (Windows ou Mac) ;
- `Titre_5.1.wav` : re-render 5.1 du Renderer ; il remplace le 5.1 calculé et l'appli affiche l'écart ;
- `Titre_Apple.wav` : bounce de Logic Pro (Mac) avec le plug-in Dolby Atmos réglé sur Apple Renderer.

Sous Windows, le rendu d'Apple s'écoute sur iPhone ou iPad : MP4 « Music » exporté du Renderer, lu dans l'app Fichiers.

## Ce que valent les chiffres

- **5.1** : la mesure de référence, sur le même signal que le Renderer (re-render 5.1 avec downmix et trims). Trims automatiques : −3 dB sur surrounds et plafonds, par source et selon sa position ; la courbe exacte n'est pas publiée.
- **7.1.4** : indicatif, pondérations BS.1770 pour l'immersif.
- **Binaural** : exact si l'export binaural du Renderer est déposé avec le master ; sinon c'est une estimation par HRTF (KU100), marquée comme telle. Déposer deux ou trois masters avec leurs re-renders 5.1 et BIN permet de régler l'appli sur le Renderer (`src/learn.js`) ; elle affiche alors l'écart obtenu sur des titres mis de côté.

Limites connues :

- le limiteur de la sortie de mesure de Dolby et le spatial coding ne sont pas reproduits ;
- Near, Mid et Far ne diffèrent que par le niveau appris, sans réverbération ; Off est respecté ;
- la balance avant/arrière manuelle, la divergence d'objet, le HOA et les matrices sont ignorés, avec un avertissement.

## Vérifications

- Signaux de conformité EBU Tech 3341 et 3342 dans les tests ; valeurs comparées à FFmpeg `ebur128`.
- Rendu des objets comparé à l'EBU ADM Renderer (ITU-R BS.2127) sur fichiers de synthèse et sur des extraits des masters Meridian et Nocturne (Netflix Open Content).
- Pas encore comparé aux valeurs affichées par le Dolby Atmos Renderer.

## Développer

```
npm install
npm test
npm run build   # régénère dist/atmos-loudness.html
```

`src/adm.js` lit l'ADM, `src/panner.js` place les objets, `src/binaural.js` convolue, `src/loudness.js` mesure, `src/analyze.js` enchaîne le tout, `src/stream.js`, `src/player.js` et `src/monitor.js` servent à l'écoute et à l'export. Licences tierces : voir `NOTICE`.
