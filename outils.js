'use strict';

// Outils : couper le début ou la fin d'un morceau, agir sur plusieurs musiques à la fois, copier les
// fichiers hors de l'appli, réunir les doublons, place utilisée.

/* ---------- Couper le début ou la fin ---------- */

let pisteCoupee = null;
let coupe = { debut: 0, fin: 0 };   // en secondes ; fin 0 : jusqu'au bout

const dureeCoupee = () => (pisteCoupee?.id === courantId && Number.isFinite(audio.duration) ? audio.duration : pisteCoupee?.duree) || 0;

function dessinerCoupe() {
  const total = dureeCoupee();
  $('coupe-debut').textContent = coupe.debut ? minutes(coupe.debut) : 'Début';
  $('coupe-fin').textContent = coupe.fin ? minutes(coupe.fin) : 'Fin';
  $('coupe-reste').textContent = total ? `Durée écoutée : ${minutes((coupe.fin || total) - coupe.debut)} sur ${minutes(total)}` : '';
  $('coupe-entier').hidden = !coupe.debut && !coupe.fin;
}

// Garde au moins 5 secondes de musique entre le début et la fin.
function reglerCoupe(quoi, valeur) {
  const total = dureeCoupee();
  const v = Math.round(valeur);
  if (quoi === 'debut') coupe.debut = Math.max(0, Math.min(v, Math.floor(coupe.fin || total) - 5));
  else coupe.fin = v >= Math.floor(total) ? 0 : Math.max(v, coupe.debut + 5);
  dessinerCoupe();
}

function ouvrirCoupe(piste) {
  pisteCoupee = piste;
  coupe = { debut: debutDe(piste), fin: finDe(piste) };
  $('coupe-titre').textContent = piste.nom;
  // Il faut entendre le morceau pour choisir où couper.
  if (piste.id !== courantId) choisir(piste.id);
  else if (audio.paused) demarrer();
  dessinerCoupe();
  $('coupe').showModal();
}

// Fait entendre le résultat : le début choisi, ou les dernières secondes avant la fin.
function ecouterCoupe(quoi) {
  audio.currentTime = quoi === 'debut' ? coupe.debut : Math.max(0, (coupe.fin || dureeCoupee()) - 4);
  tempsPrecedent = audio.currentTime;
  if (audio.paused) demarrer();
}

document.querySelectorAll('[data-coupe]').forEach((b) => {
  const [quoi, action] = b.dataset.coupe.split(' ');
  b.onclick = () => {
    if (action === 'ici') reglerCoupe(quoi, audio.currentTime);
    else reglerCoupe(quoi, (quoi === 'debut' ? coupe.debut : coupe.fin || dureeCoupee()) + Number(action));
    if (action !== 'ici') ecouterCoupe(quoi);
  };
});
$('coupe-entier').onclick = () => { coupe = { debut: 0, fin: 0 }; dessinerCoupe(); };
$('coupe-garder').onclick = async () => {
  $('coupe').close();
  if (!trouver(pisteCoupee.id)) return;
  await changerInfos(pisteCoupee, { debut: coupe.debut, fin: coupe.fin });
  majBoucle();
  if (pisteCoupee.id === courantId && coupe.fin && audio.currentTime >= coupe.fin) audio.currentTime = coupe.debut;
  confirme(coupe.debut || coupe.fin ? 'Coupure enregistrée' : 'Le morceau sera lu en entier');
};
// Pendant le réglage, on peut toucher Lecture et écouter après la fin choisie : elle ne compte qu'ensuite.
audio.addEventListener('timeupdate', () => {
  if ($('coupe').open) $('coupe-position').textContent = minutes(audio.currentTime);
});

/* ---------- Plusieurs musiques à la fois ---------- */

let choisies = null;        // identifiants cochés, ou null hors de ce mode
let pageDuChoix = '';

function commencerSelection() {
  choisies = new Set();
  pageDuChoix = page;
  reorganiser = false;
  dessiner();
}

function finirSelection() {
  choisies = null;
  majBarre();
  dessiner();
}

const vueDuChoix = () => (page === 'detail' ? vue : 'tous');
const pistesChoisies = () => pistesDe(vueDuChoix(), page === 'musiques').filter((p) => choisies.has(p.id));

function majBarre() {
  // Changer d'écran arrête la sélection.
  if (choisies && page !== pageDuChoix) choisies = null;
  const actif = !!choisies;
  $('barre').hidden = !actif;
  document.querySelector('nav').hidden = actif;
  $('mini').hidden = actif || courantId === null;
  if (!actif) return;
  const n = pistesChoisies().length;
  $('barre-compte').textContent = n ? `${n} choisie${n > 1 ? 's' : ''}` : 'Touche les musiques';
  $('barre-retirer').hidden = !playlistDe(vueDuChoix());
  document.querySelectorAll('#barre .actions button').forEach((b) => { b.disabled = !n; });
}

function ligneAChoisir(piste, v) {
  const ligne = element('li', 'achoisir');
  ligne.dataset.id = piste.id;
  ligne.dataset.vue = v;
  const b = element('button', 'morceau');
  b.setAttribute('aria-pressed', String(choisies.has(piste.id)));
  b.append(image(imageDe(piste)), textes(piste.nom, infosDe(piste, v)), element('span', 'rondcoche'));
  b.onclick = () => {
    if (!choisies.delete(piste.id)) choisies.add(piste.id);
    b.setAttribute('aria-pressed', String(choisies.has(piste.id)));
    majBarre();
  };
  ligne.append(b);
  return ligne;
}

$('barre-tout').onclick = () => {
  const visibles = pistesDe(vueDuChoix(), page === 'musiques');
  const tout = visibles.every((p) => choisies.has(p.id));
  choisies = new Set(tout ? [] : visibles.map((p) => p.id));
  dessiner();
};
$('barre-fin').onclick = finirSelection;
$('barre-playlist').onclick = async () => {
  const ids = pistesChoisies().map((p) => p.id);
  const valeur = await proposer(`Ranger ${pluriel(ids.length, 'musique')} dans`, [
    ...playlists.map((p) => ({ valeur: p.id, texte: p.nom, ic: 'playlists' })),
    { valeur: null, texte: 'Nouvelle playlist', ic: 'plus' }
  ]);
  if (valeur === undefined) return;
  const playlist = valeur === null ? await creerPlaylist() : playlistDe(valeur);
  if (!playlist) return;
  const nouveaux = ids.filter((id) => !playlist.morceaux.includes(id));
  playlist.morceaux.push(...nouveaux);
  await garderPlaylists();
  finirSelection();
  confirme(nouveaux.length ? `${pluriel(nouveaux.length, 'musique')} dans « ${playlist.nom} »` : `Déjà dans « ${playlist.nom} »`);
};
$('barre-retirer').onclick = async () => {
  const playlist = playlistDe(vueDuChoix());
  const ids = new Set(pistesChoisies().map((p) => p.id));
  playlist.morceaux = playlist.morceaux.filter((id) => !ids.has(id));
  await garderPlaylists();
  finirSelection();
  confirme(`${pluriel(ids.size, 'musique')} en moins dans « ${playlist.nom} »`);
};
$('barre-copier').onclick = () => copierFichiers(pistesChoisies());
$('barre-supprimer').onclick = async () => {
  const liste = pistesChoisies();
  const n = pluriel(liste.length, 'musique');
  if (!await confirmer(`Supprimer ${n} ?`, 'Elles seront effacées de ce téléphone.', `Supprimer ${n}`)) return;
  for (const piste of liste) await effacerPiste(piste);
  finirSelection();
  confirme(`${n} en moins`);
};

/* ---------- Copier les fichiers hors de l'appli ---------- */

// La feuille de partage de l'iPhone propose « Enregistrer dans Fichiers ». Le nom d'origine est gardé :
// réimporté plus tard, le morceau est reconnu par la sauvegarde.
async function copierFichiers(liste) {
  const extensions = { 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac' };
  const fichiers = liste.map((p) => new File([p.blob], `${p.original}.${extensions[p.blob.type] || 'm4a'}`, { type: p.blob.type || 'audio/mp4' }));
  if (!fichiers.length) return;
  if (!navigator.canShare?.({ files: fichiers })) return dire('Cet appareil ne permet pas de copier les fichiers.');
  try {
    await navigator.share({ files: fichiers });
    if (choisies) finirSelection();
    confirme(fichiers.length > 1 ? 'Copies terminées' : 'Copie terminée');
  } catch (erreur) {
    if (erreur.name !== 'AbortError') dire('La copie n’a pas marché. Essaie avec moins de musiques à la fois.');
  }
}

/* ---------- Doublons ---------- */

// « GAZO - DIE (Paroles) » et « Gazo - DIE [Clip officiel] » : même titre une fois ces mots enlevés.
// « (Remix) » ou « (Techno) » restent : ce sont d'autres versions.
function titreSimple(piste) {
  const mots = /[([][^)\]]*\b(clip|officiel|official|audio|video|lyrics?|paroles|visualizer|prod)\b[^)\]]*[)\]]/g;
  return sansAccents(piste.nom).replace(mots, ' ').replace(/\b(feat|ft)\b.*$/, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    || sansAccents(piste.nom);
}

function trouverDoublons() {
  const parTitre = new Map();
  for (const piste of pistes) {
    const titre = titreSimple(piste);
    const artistes = artistesDe(piste).map(sansAccents);
    const groupes = parTitre.get(titre) || [];
    // Même artiste, et à peu près la même durée.
    const groupe = groupes.find((g) => {
      const p = g[0];
      const autres = artistesDe(p).map(sansAccents);
      return (artistes.some((a) => autres.includes(a)) || (!artistes.length && !autres.length))
        && (!p.duree || !piste.duree || Math.abs(p.duree - piste.duree) <= 20);
    });
    if (groupe) groupe.push(piste);
    else groupes.push([piste]);
    parTitre.set(titre, groupes);
  }
  return [...parTitre.values()].flat().filter((g) => g.length > 1);
}

// Le morceau gardé : celui qui joue, sinon le plus écouté, sinon le plus ancien.
const aGarder = (groupe) => groupe.find((p) => p.id === courantId)
  || [...groupe].sort((a, b) => b.ecoutes - a.ecoutes || b.favori - a.favori || a.id - b.id)[0];

async function reunir(groupe) {
  const garde = aGarder(groupe);
  const autres = groupe.filter((p) => p !== garde);
  const ids = new Set(groupe.map((p) => p.id));
  for (const l of playlists) {
    // Le morceau gardé prend la place du premier exemplaire, sans apparaître deux fois.
    const place = l.morceaux.findIndex((id) => ids.has(id));
    if (place < 0) continue;
    l.morceaux[place] = garde.id;
    l.morceaux = l.morceaux.filter((id, i) => i === place || !ids.has(id));
  }
  await garderPlaylists();
  await changerInfos(garde, {
    favori: groupe.some((p) => p.favori),
    ecoutes: groupe.reduce((n, p) => n + p.ecoutes, 0),
    derniere: Math.max(...groupe.map((p) => p.infos.derniere || 0)),
    lien: garde.infos.lien || groupe.find((p) => p.infos.lien)?.infos.lien,
    mois: groupe.reduce((total, p) => {
      for (const [mois, n] of Object.entries(p.infos.mois || {})) total[mois] = (total[mois] || 0) + n;
      return total;
    }, {})
  });
  for (const piste of autres) await effacerPiste(piste);
  return autres.length;
}

function dessinerDoublons() {
  const groupes = trouverDoublons();
  $('doublons-aide').textContent = groupes.length
    ? 'Un seul exemplaire est gardé, avec ses playlists, ses favoris et ses écoutes.'
    : 'Aucun doublon : chaque musique est là une seule fois.';
  $('doublons-tout').hidden = groupes.length < 2;
  $('doublons-liste').replaceChildren(...groupes.map((g) => {
    const ligne = element('li');
    const corps = element('span', 'morceau');
    const durees = g.map((p) => (p.duree ? minutes(p.duree) : '')).filter(Boolean).join(' et ');
    corps.append(image(imageDe(g[0])), textes(g[0].nom, [g[0].artistes, `${g.length} fois`, durees].filter(Boolean).join(' · ')));
    const b = element('button', 'bouton mince', 'Réunir');
    b.onclick = async () => { await reunir(g); dessinerDoublons(); dessiner(); confirme('Doublon réuni'); };
    ligne.append(corps, b);
    return ligne;
  }));
}

$('doublons-ouvrir').onclick = () => { dessinerDoublons(); $('doublons').showModal(); $('doublons').scrollTop = 0; };
$('doublons-tout').onclick = async () => {
  const groupes = trouverDoublons();
  const n = groupes.reduce((total, g) => total + g.length - 1, 0);
  if (!await confirmer(`Réunir ${pluriel(groupes.length, 'musique')} ?`, `${pluriel(n, 'copie')} en trop ${n > 1 ? 'seront effacées' : 'sera effacée'} de ce téléphone.`, 'Tout réunir')) return;
  for (const g of groupes) await reunir(g);
  dessinerDoublons();
  dessiner();
  confirme(`${pluriel(n, 'doublon')} en moins`);
};

/* ---------- Place utilisée ---------- */

function texteTaille(octets) {
  const mo = octets / 1e6;
  return mo >= 1000 ? `${(mo / 1000).toFixed(1).replace('.', ',')} Go` : `${Math.round(mo)} Mo`;
}

// 95 minutes : « 1 h 35 ».
function texteDuree(secondes) {
  const m = Math.round(secondes / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

const dureeTotale = (liste) => liste.reduce((n, p) => n + p.duree, 0);

function dessinerPlace() {
  $('place').textContent = texteTaille(pistes.reduce((n, p) => n + p.blob.size, 0));
  $('place-detail').textContent = [pluriel(pistes.length, 'musique'), pistes.length ? texteDuree(dureeTotale(pistes)) : ''].filter(Boolean).join(' · ');
}
