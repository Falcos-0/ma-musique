'use strict';

// Extrait l'image rangée dans un fichier M4A (moov > udta > meta > ilst > covr > data).
// Renvoie un Blob, ou null si le fichier n'en contient pas.
async function extrairePochette(fichier) {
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
    if (taille < entete) return null;
    if (nomBloc(vue, 0) === 'moov') {
      moov = await fichier.slice(debut + entete, debut + taille).arrayBuffer();
      break;
    }
    debut += taille;
  }
  if (!moov) return null;

  const vue = new DataView(moov);
  let [o, fin] = [0, moov.byteLength];
  for (const voulu of ['udta', 'meta', 'ilst', 'covr', 'data']) {
    let trouve = false;
    while (o + 8 <= fin) {
      const taille = vue.getUint32(o);
      if (taille < 8 || o + taille > fin) return null;
      if (nomBloc(vue, o) === voulu) {
        fin = o + taille;
        o += voulu === 'meta' ? 12 : 8;   // « meta » a 4 octets de plus
        trouve = true;
        break;
      }
      o += taille;
    }
    if (!trouve) return null;
  }
  const type = vue.getUint32(o) === 14 ? 'image/png' : 'image/jpeg';
  return new Blob([moov.slice(o + 8, fin)], { type });
}
