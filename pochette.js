'use strict';

// Lit ce qui est écrit dans un fichier M4A (moov > udta > meta > ilst) : artiste, album et pochette.
// Renvoie un objet vide si le fichier ne contient rien de lisible.
async function lireEtiquettes(fichier) {
  const nomBloc = (vue, o) => String.fromCharCode(...new Uint8Array(vue.buffer, o + 4, 4));

  // Cherche le bloc « moov » sans lire tout le fichier en mémoire.
  let debut = 0;
  let moov = null;
  while (debut + 8 <= fichier.size) {
    const vue = new DataView(await fichier.slice(debut, debut + 16).arrayBuffer());
    let taille = vue.getUint32(0);
    let entete = 8;
    if (taille === 1 && vue.byteLength >= 16) {
      taille = vue.getUint32(8) * 2 ** 32 + vue.getUint32(12);
      entete = 16;
    } else if (taille === 0) {
      taille = fichier.size - debut;
    }
    if (taille < entete) return {};
    if (nomBloc(vue, 0) === 'moov') {
      moov = await fichier.slice(debut + entete, debut + taille).arrayBuffer();
      break;
    }
    debut += taille;
  }
  if (!moov) return {};

  const vue = new DataView(moov);
  // Liste les blocs rangés entre « debut » et « fin ».
  const blocs = (debut, fin) => {
    const trouves = {};
    for (let o = debut; o + 8 <= fin;) {
      const taille = vue.getUint32(o);
      if (taille < 8 || o + taille > fin) break;
      trouves[nomBloc(vue, o)] ??= { debut: o + 8, fin: o + taille };
      o += taille;
    }
    return trouves;
  };

  const udta = blocs(0, moov.byteLength).udta;
  const meta = udta && blocs(udta.debut, udta.fin).meta;
  const ilst = meta && blocs(meta.debut + 4, meta.fin).ilst;   // « meta » a 4 octets de plus
  if (!ilst) return {};
  const champs = blocs(ilst.debut, ilst.fin);
  const donnee = (nom) => champs[nom] && blocs(champs[nom].debut, champs[nom].fin).data;
  const texte = (nom) => {
    const d = donnee(nom);
    return d ? new TextDecoder().decode(moov.slice(d.debut + 8, d.fin)).trim() : '';
  };

  const infos = {};
  const artiste = texte('©ART').replace(/\s*-\s*Topic$/i, '').replace(/\s*(VEVO|OFFICIEL|OFFICIAL)$/i, '');
  if (artiste) infos.artiste = artiste;
  if (texte('©alb')) infos.album = texte('©alb');
  const image = donnee('covr');
  if (image) {
    const type = vue.getUint32(image.debut) === 14 ? 'image/png' : 'image/jpeg';
    infos.pochette = new Blob([moov.slice(image.debut + 8, image.fin)], { type });
  }
  return infos;
}

// Les miniatures YouTube ont souvent des bandes noires en haut et en bas : on les enlève et on
// garde un carré au centre.
async function recadrer(image) {
  const source = await createImageBitmap(image);
  const { width: l, height: h } = source;
  const toile = document.createElement('canvas');
  const dessin = toile.getContext('2d', { willReadFrequently: true });
  toile.width = 32;
  toile.height = 120;
  dessin.drawImage(source, 0, 0, 32, 120);
  const pixels = dessin.getImageData(0, 0, 32, 120).data;
  const noire = (y) => {
    for (let i = y * 128; i < (y + 1) * 128; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 60) return false;
    return true;
  };
  let bande = 0;
  while (bande < 24 && noire(bande) && noire(119 - bande)) bande++;
  if (bande) bande++;   // la ligne de transition est encore un peu sombre
  const hauteur = h * (1 - (2 * bande) / 120);
  const cote = Math.min(l, hauteur);
  toile.width = toile.height = Math.min(600, Math.round(cote));
  dessin.drawImage(source, (l - cote) / 2, (h - cote) / 2, cote, cote, 0, 0, toile.width, toile.width);
  source.close();
  return new Promise((resoudre) => toile.toBlob(resoudre, 'image/jpeg', 0.88));
}
