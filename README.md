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

Le bouton de lecture de chaque titre fait entendre le binaural mesuré (export du Renderer s'il est associé, sinon l'estimation) ; cliquer sur la courbe déplace la lecture.

En ligne de commande : `node cli.mjs *.wav` (ajouter `--json` pour les données complètes).

## Ce que valent les chiffres

- **5.1** : la mesure de référence. Dolby mesure toujours la loudness d'un mix Atmos sur un re-render 5.1. Downmix et trims manuels du fichier sont appliqués.
- **7.1.4** : indicatif, pondérations BS.1770 pour l'immersif.
- **Binaural** : exact si l'export binaural du Renderer est déposé avec le master ; sinon c'est une estimation par HRTF (KU100), marquée comme telle. L'app propose de la calibrer dès qu'elle dispose d'un export réel.

Limites connues :

- les trims 5.1 « automatiques » de Dolby ne sont pas publiés et comptent pour 0 dB ;
- Near, Mid et Far sont rendus de la même façon, Off est respecté ;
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

`src/adm.js` lit l'ADM, `src/panner.js` place les objets, `src/binaural.js` convolue, `src/loudness.js` mesure, `src/analyze.js` enchaîne le tout, `src/stream.js` et `src/player.js` servent à l'écoute. Licences tierces : voir `NOTICE`.
