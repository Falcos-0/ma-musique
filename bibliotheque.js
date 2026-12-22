'use strict';

// Bibliothèque : accueil, listes, recherche, tris, favoris, playlists, modification des infos,
// sauvegarde. Le démarrage de l'appli est à la fin.

let playlists = [];    // { id, nom, morceaux: [identifiants] }
let vue = 'favoris';   // liste ouverte dans l'écran « detail »
let retour = 'accueil'; // écran d'où l'on a ouvert cette liste
let recherche = '';
let rayon = 'titres';  // écran Musiques : titres, artistes ou albums
let reorganiser = false;
let chargee = false;
let ecouteComptee = false;

// Une « vue » est une liste de morceaux : tous, recents, favoris, mix, top, artiste:Nom, album:Nom,
// ou l'identifiant d'une playlist.
const NOMS = {
  tous: 'Toutes mes musiques', recents: 'Ajoutés récemment', favoris: 'Favoris',
  mix: 'Mix du jour', top: 'Les plus écoutés', entendus: 'Écoutés récemment', oublies: 'À redécouvrir'
};
const ICONES = { favoris: 'coeur-plein', mix: 'mix', top: 'stats', entendus: 'horloge', oublies: 'boussole' };
const TRIS = {
  ajout: 'Ordre d’ajout', recent: 'Plus récents d’abord', titre: 'Titre (A à Z)',
  artiste: 'Artiste (A à Z)', album: 'Album (A à Z)', ecoutes: 'Plus écoutés d’abord'
};
const playlistDe = (v) => playlists.find((p) => p.id === v);
const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;

function nomDeVue(v) {
  if (v.startsWith('artiste:')) return v.slice(8) || 'Artiste inconnu';
  if (v.startsWith('album:')) return v.slice(6);
  return NOMS[v] || playlistDe(v)?.nom || 'Ma Musique';
}

/* ---------- Enregistrement ---------- */

const garderPlaylists = () => transaction('readwrite', (s) => s.put({ id: 'playlists', liste: playlists }), 'infos');

async function changerInfos(piste, changements) {
  piste.infos = { ...piste.infos, ...changements, id: piste.id };
  appliquerInfos(piste);
  await transaction('readwrite', (s) => s.put(piste.infos), 'infos');
}

async function oublierInfos(id) {
  playlists.forEach((p) => { p.morceaux = p.morceaux.filter((x) => x !== id); });
  await garderPlaylists();
  await transaction('readwrite', (s) => s.delete(id), 'infos');
}

/* ---------- Contenu d'une vue ---------- */

const sansAccents = (texte) => texte.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const comparer = (a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base', numeric: true });
// Les morceaux sans artiste ou sans album vont à la fin.
const parTexte = (champ) => (a, b) => (!a[champ] - !b[champ]) || comparer(a[champ], b[champ]) || comparer(a.nom, b.nom);
const artistesDe = (piste) => piste.artistes.split(',').map((a) => a.trim()).filter(Boolean);
const triDe = (v) => prefs.tris[v] || 'ajout';

// Texte de recherche d'un morceau, gardé pour ne pas le refaire à chaque lettre tapée.
const texteDePiste = (p) => (p.texte ??= sansAccents(`${p.nom} ${p.artistes} ${p.album}`));

function filtrer(liste, texteDe) {
  const mots = sansAccents(recherche).split(/\s+/).filter(Boolean);
  return liste.filter((x) => {
    const texte = texteDe(x);
    return mots.every((mot) => texte.includes(mot));
  });
}

function pistesDe(v, avecRecherche = false) {
  const playlist = playlistDe(v);
  let liste;
  if (playlist) liste = playlist.morceaux.map(trouver).filter(Boolean);
  else if (v === 'favoris') liste = pistes.filter((p) => p.favori);
  else if (v === 'mix') return mixDuJour(pistes);
  else if (v === 'recents') return [...pistes].reverse();
  else if (v === 'top') return pistes.filter((p) => p.ecoutes).sort((a, b) => b.ecoutes - a.ecoutes || comparer(a.nom, b.nom)).slice(0, 50);
  else if (v === 'entendus') return pistes.filter((p) => p.infos.derniere).sort((a, b) => b.infos.derniere - a.infos.derniere).slice(0, 50);
  // Jamais écoutés d'abord, puis ceux qu'on n'a pas entendus depuis le plus longtemps.
  else if (v === 'oublies') return mixDuJour(pistes, 'oublies', pistes.length).sort((a, b) => (a.infos.derniere || a.ecoutes) - (b.infos.derniere || b.ecoutes)).slice(0, 30);
  else if (v.startsWith('artiste:')) {
    const voulu = sansAccents(v.slice(8));
    liste = pistes.filter((p) => (voulu ? artistesDe(p).some((a) => sansAccents(a) === voulu) : !p.artistes));
  } else if (v.startsWith('album:')) {
    const voulu = sansAccents(v.slice(6));
    liste = pistes.filter((p) => p.album && sansAccents(p.album) === voulu);
  } else liste = [...pistes];

  const tri = triDe(v);
  if (tri === 'recent') liste.reverse();
  else if (tri === 'titre') liste.sort((a, b) => comparer(a.nom, b.nom));
  else if (tri === 'artiste') liste.sort(parTexte('artistes'));
  else if (tri === 'album') liste.sort(parTexte('album'));
  else if (tri === 'ecoutes') liste.sort((a, b) => b.ecoutes - a.ecoutes || comparer(a.nom, b.nom));
  return avecRecherche && recherche ? filtrer(liste, texteDePiste) : liste;
}

const idsDe = (v, avecRecherche) => pistesDe(v, avecRecherche).map((p) => p.id);

// Regroupe les morceaux par artiste ou par album : [{ nom, pistes }], de A à Z.
function grouper(quoi) {
  const groupes = new Map();
  for (const piste of pistes) {
    const noms = quoi === 'artistes' ? artistesDe(piste) : [piste.album].filter(Boolean);
    if (quoi === 'artistes' && !noms.length) noms.push('');
    for (const nom of noms) {
      const cle = sansAccents(nom);
      if (!groupes.has(cle)) groupes.set(cle, { nom, pistes: [] });
      groupes.get(cle).pistes.push(piste);
    }
  }
  return [...groupes.values()].sort((a, b) => (!a.nom - !b.nom) || comparer(a.nom, b.nom));
}

/* ---------- Morceaux à l'écran ---------- */

const imageDe = (piste) => piste?.petite || piste?.pochette || 'icone-180.png';   // pour les listes
const grandeImageDe = (piste) => piste?.pochette || 'icone-180.png';

function textes(nom, infos) {
  const texte = element('span', 'texte');
  texte.append(element('span', 'nom', nom), element('span', 'infos', infos));
  return texte;
}

function image(source) {
  const img = element('img');
  img.alt = '';
  img.src = source;
  return img;
}

// Quatre pochettes ensemble, une seule, ou une icône si la liste est vide.
function mosaique(conteneur, liste, ic = 'playlists', source = imageDe) {
  conteneur.textContent = '';
  const avec = liste.filter((p) => p.pochette);
  const images = avec.length >= 4 ? avec.slice(0, 4) : liste.length ? [avec[0] || liste[0]] : [];
  conteneur.classList.toggle('seule', images.length < 2);
  if (images.length) conteneur.append(...images.map((p) => image(source(p))));
  else conteneur.append(icone(ic));
  return conteneur;
}

const infosDe = (piste, v) => [piste.artistes, piste.album,
  v === 'top' || triDe(v) === 'ecoutes' ? pluriel(piste.ecoutes, 'écoute') : ''].filter(Boolean).join(' · ');

function ligneMorceau(piste, v) {
  if (choisies && v === vueDuChoix()) return ligneAChoisir(piste, v);
  const ligne = element('li', piste.id === courantId ? 'actif' : '');
  ligne.dataset.id = piste.id;
  ligne.dataset.vue = v;
  const titre = element('button', 'morceau');
  titre.append(image(imageDe(piste)), textes(piste.nom, infosDe(piste, v)));
  titre.onclick = () => toucher(piste, v);
  ligne.append(titre);
  if (piste.favori) ligne.append(icone('coeur-plein'));
  const plus = boutonIcone('points', `Options pour ${piste.nom}`, 'rond plus');
  plus.onclick = () => ouvrirMenu(piste, v);
  ligne.append(plus);
  return ligne;
}

// Le morceau déjà en cours ouvre le lecteur au lieu de repartir du début.
function toucher(piste, v) {
  if (piste.id !== courantId) return choisir(piste.id, v);
  if (audio.paused) demarrer();
  ouvrirLecteur();
}

function ligneEnsemble(v, nom, liste, infos, classe = '') {
  const ligne = element('li', 'ensemble');
  const b = element('button', `morceau ${classe}`);
  b.append(classe ? image(imageDe(liste.find((p) => p.pochette)))
    : ICONES[v] ? mosaique(element('span'), [], ICONES[v]) : mosaique(element('span'), liste));
  if (!classe) b.firstChild.classList.add('mosaique');
  b.append(textes(nom, infos));
  b.onclick = () => ouvrirVue(v);
  ligne.append(b, icone('droite'));
  return ligne;
}

// Met à jour un morceau partout où il est affiché (sa pochette arrive après la liste).
function majLigne(piste) {
  document.querySelectorAll(`main [data-id="${piste.id}"]`).forEach((e) => {
    e.querySelector('img').src = e.classList.contains('vignette') ? grandeImageDe(piste) : imageDe(piste);
    e.querySelector('.nom').textContent = piste.nom;
    e.querySelector('.infos').textContent = infosDe(piste, e.dataset.vue);
  });
}

function majActif() {
  document.querySelectorAll('main li[data-id]').forEach((e) => e.classList.toggle('actif', Number(e.dataset.id) === courantId));
}

/* ---------- Les écrans ---------- */

function dessinerAccueil() {
  $('bienvenue').hidden = !chargee || pistes.length > 0;
  $('accueil-contenu').hidden = !pistes.length;
  if (!pistes.length) return;
  const carte = (nom, infos, visuel, action) => {
    const b = element('button', 'vignette');
    const t = textes(nom, infos);
    b.append(visuel, ...t.childNodes);
    b.onclick = action;
    return b;
  };
  const rangee = (id, v) => $(id).replaceChildren(...pistesDe(v).slice(0, 12).map((p) => {
    const b = carte(p.nom, infosDe(p, v), image(grandeImageDe(p)), () => toucher(p, v));
    b.dataset.id = p.id;
    b.dataset.vue = v;
    return b;
  }));
  rangee('recents', 'recents');
  rangee('entendus', 'entendus');
  $('entendus-titre').hidden = $('entendus').hidden = $('entendus').children.length < 3;
  const nouvelle = carte('Nouvelle', 'Créer une playlist', mosaique(element('span', 'mosaique'), [], 'plus'), creerEtOuvrir);
  nouvelle.id = 'accueil-nouvelle';
  $('accueil-playlists').replaceChildren(...playlists.map((p) => {
    const liste = pistesDe(p.id);
    return carte(p.nom, pluriel(liste.length, 'musique'), mosaique(element('span', 'mosaique'), liste), () => ouvrirVue(p.id));
  }), nouvelle);
}

/* Recherche : des propositions dès la première lettre, les sons d'abord, puis playlists, puis artistes. */

const APERCU = 5;             // propositions par catégorie avant « Voir tout »
let recherches = '';          // texte tapé dans l'onglet Rechercher
let deplies = new Set();      // catégories affichées en entier

// 0 : le nom commence par le texte ; 1 : un de ses mots ; 2 : le texte est dedans ;
// 3 : les mots sont dans le nom ou les détails (artiste, album) ; -1 : rien à voir.
function pertinence(nom, details = '') {
  const texte = sansAccents(recherches).replace(/\s+/g, ' ');
  const n = sansAccents(nom);
  if (n.startsWith(texte)) return 0;
  if (n.split(/[^\p{L}\p{N}]+/u).some((mot, i, mots) => mots.slice(i).join(' ').startsWith(texte))) return 1;
  if (texte.length < 2) return -1;   // une seule lettre : seulement ce qui commence par elle
  if (n.includes(texte)) return 2;
  const tout = `${n} ${sansAccents(details)}`;
  return texte.split(' ').every((mot) => tout.includes(mot)) ? 3 : -1;
}

function classer(liste, nomDe, detailsDe) {
  return liste.map((x) => ({ x, rang: pertinence(nomDe(x), detailsDe?.(x)) }))
    .filter((r) => r.rang >= 0)
    .sort((a, b) => a.rang - b.rang || comparer(nomDe(a.x), nomDe(b.x)))
    .map((r) => r.x);
}

function resultats() {
  if (!recherches) return { sons: [], listes: [], artistes: [] };
  return {
    sons: classer(pistes, (p) => p.nom, (p) => `${p.artistes} ${p.album}`),
    listes: classer(['favoris', 'mix', 'top', 'entendus', 'oublies', ...playlists.map((p) => p.id)], nomDeVue),
    artistes: classer(grouper('artistes').filter((g) => g.nom), (g) => g.nom)
  };
}

function dessinerRecherche() {
  const { sons, listes, artistes } = resultats();
  const musiques = (n) => pluriel(n, 'musique');
  const bloc = (cle, titre, trouves, ligne) => {
    if (!trouves.length) return [];
    const ul = element('ul', 'morceaux');
    ul.id = `resultats-${cle}`;
    ul.append(...(deplies.has(cle) ? trouves : trouves.slice(0, APERCU)).map(ligne));
    const blocs = [element('h2', '', titre), ul];
    if (trouves.length > APERCU && !deplies.has(cle)) {
      const tout = element('button', 'tout', `Voir les ${trouves.length}`);
      tout.onclick = () => { deplies.add(cle); dessiner(); };
      blocs.push(tout);
    }
    return blocs;
  };
  $('resultats').replaceChildren(
    ...bloc('sons', 'Sons', sons, (p) => ligneMorceau(p, 'tous')),
    ...bloc('playlists', 'Playlists', listes, (v) => ligneEnsemble(v, nomDeVue(v), pistesDe(v), musiques(pistesDe(v).length))),
    ...bloc('artistes', 'Artistes', artistes, (g) => ligneEnsemble(`artiste:${g.nom}`, g.nom, g.pistes, musiques(g.pistes.length), 'rondes'))
  );
  $('chercher-vider').hidden = !recherches;
  $('chercher-vide').hidden = $('resultats').children.length > 0;
  $('chercher-vide').textContent = recherches ? `Aucun résultat pour « ${recherches} ».` : 'Écris une lettre : les propositions arrivent tout de suite.';
}

function dessinerMusiques() {
  const titres = rayon === 'titres';
  document.querySelectorAll('[data-rayon]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.rayon === rayon)));
  $('recherche-vider').hidden = !recherche;
  $('liste').hidden = !titres;
  $('groupes').hidden = titres;
  $('tri').hidden = $('choisir').hidden = !titres || !pistes.length || !!choisies;
  $('rayons').hidden = !!choisies;

  let n = 0;
  let duree = 0;
  if (titres) {
    const liste = pistesDe('tous', true);
    n = liste.length;
    duree = dureeTotale(liste);
    $('liste').replaceChildren(...liste.map((p) => ligneMorceau(p, 'tous')));
  } else {
    const groupes = filtrer(grouper(rayon), (g) => sansAccents(g.nom));
    n = groupes.length;
    const [prefixe, inconnu] = rayon === 'artistes' ? ['artiste:', 'Artiste inconnu'] : ['album:', ''];
    $('groupes').replaceChildren(...groupes.map((g) =>
      ligneEnsemble(prefixe + g.nom, g.nom || inconnu, g.pistes, pluriel(g.pistes.length, 'musique'), rayon === 'artistes' ? 'rondes' : 'carrees')));
  }
  $('actions').hidden = !titres || !n || !!choisies;
  $('compte').textContent = titres && n ? [pluriel(n, 'musique'), duree ? texteDuree(duree) : '', TRIS[triDe('tous')]].filter(Boolean).join(' · ') : '';
  $('vide').hidden = !chargee || n > 0;
  $('vide').textContent = !pistes.length ? 'Aucune musique pour le moment. Touche « Ajouter » en bas à droite.'
    : recherche ? `Aucun résultat pour « ${recherche} ».`
    : 'Aucun album renseigné. Pour en mettre un : ⋯ sur un morceau, puis « Modifier ».';
}

function dessinerPlaylists() {
  const mix = pistesDe('mix');
  $('playlists').replaceChildren(
    ligneEnsemble('favoris', 'Favoris', [], pluriel(pistesDe('favoris').length, 'musique')),
    ligneEnsemble('mix', 'Mix du jour', [], mix.length ? 'Une sélection différente chaque jour' : 'Vide pour le moment'),
    ligneEnsemble('oublies', 'À redécouvrir', [], 'Oubliées ou jamais écoutées'),
    ...playlists.map((p) => {
      const liste = pistesDe(p.id);
      return ligneEnsemble(p.id, p.nom, liste, [pluriel(liste.length, 'musique'), dureeTotale(liste) ? texteDuree(dureeTotale(liste)) : ''].filter(Boolean).join(' · '));
    })
  );
}

function dessinerDetail() {
  const playlist = playlistDe(vue);
  if (!playlist && vue.startsWith('p') && !NOMS[vue]) return allerA('playlists'); // playlist supprimée
  const liste = pistesDe(vue);
  if (!liste.length) reorganiser = false;
  changerRetour();
  $('detail-nom').textContent = nomDeVue(vue);
  $('detail-compte').textContent = [pluriel(liste.length, 'musique'), dureeTotale(liste) ? texteDuree(dureeTotale(liste)) : '', vue === 'mix' ? 'change chaque jour' : '',
    triDe(vue) !== 'ajout' ? TRIS[triDe(vue)] : ''].filter(Boolean).join(' · ');
  mosaique($('detail-image'), liste, ICONES[vue], grandeImageDe);
  $('detail-options').hidden = !!choisies || (!playlist && !liste.length);
  $('detail-actions').hidden = !liste.length || reorganiser || !!choisies;
  $('detail-outils').hidden = !playlist || !!choisies;
  $('detail-ajouter').hidden = reorganiser;
  $('detail-modifier').hidden = !liste.length;
  $('detail-modifier').lastChild.textContent = reorganiser ? 'Terminé' : 'Réorganiser';
  changerIcone($('detail-modifier'), reorganiser ? 'coche' : 'poignee');
  $('detail-vide').hidden = liste.length > 0;
  $('detail-vide').textContent = vue === 'favoris' ? 'Touche le cœur dans le lecteur pour retrouver ici tes morceaux préférés.'
    : vue === 'top' ? 'Écoute quelques musiques : tes préférées apparaîtront ici.'
    : playlist ? 'Cette playlist est vide. Touche « Ajouter » pour choisir des musiques.' : 'Rien ici pour le moment.';
  $('detail-liste').replaceChildren(...liste.map((p) => (reorganiser ? ligneDeplacable(p, playlist) : ligneMorceau(p, vue))));
}

function changerRetour() {
  $('detail-retour').lastChild.textContent = { accueil: 'Accueil', recherche: 'Rechercher', musiques: 'Musiques', playlists: 'Playlists' }[retour];
}

function dessinerAjouter() {
  const reliee = !!localStorage.getItem(CLE_GITHUB);
  $('connexion-absente').hidden = reliee;
  $('ajout').hidden = !reliee;
  afficherDestination();
  afficherMoyen();
  $('aide-telephone').hidden = prefs.moyen !== 'telephone';
}

function dessinerReglages() {
  const reliee = !!localStorage.getItem(CLE_GITHUB);
  $('pc-relie').hidden = !reliee;
  $('pc-non-relie').hidden = reliee;
  afficherJournal();
  dessinerPlace();
}

const DESSINS = {
  accueil: dessinerAccueil, recherche: dessinerRecherche, musiques: dessinerMusiques, playlists: dessinerPlaylists, detail: dessinerDetail,
  ajouter: dessinerAjouter, reglages: dessinerReglages, stats: () => dessinerStats()
};
function dessiner() {
  majBarre();
  DESSINS[page]();
}

function ouvrirVue(v) {
  if (ONGLETS.includes(page)) retour = page;
  vue = v;
  reorganiser = false;
  allerA('detail');
}

/* ---------- Tris ---------- */

async function trier(v) {
  const choix = Object.entries(TRIS).map(([valeur, texte]) =>
    ({ valeur, texte: valeur === 'ajout' && playlistDe(v) ? 'Ordre de la playlist' : texte }));
  const tri = await proposer('Trier par', choix, triDe(v));
  if (!tri) return;
  prefs.tris[v] = tri;
  garderPrefs();
  dessiner();
  confirme(`Tri : ${choix.find((c) => c.valeur === tri).texte}`);
}

/* ---------- Favoris et écoutes ---------- */

async function basculerFavori(piste) {
  await changerInfos(piste, { favori: !piste.favori });
  confirme(piste.favori ? 'Ajouté à tes favoris' : 'Retiré de tes favoris');
  dessiner();
  if (piste.id === courantId) majCourant();
}

// Une écoute compte après 30 secondes (ou la moitié d'un morceau très court).
function compterEcoute() {
  const piste = trouver(courantId);
  if (ecouteComptee || !piste || !audio.duration || audio.currentTime - debutDe(piste) < Math.min(30, audio.duration / 2)) return;
  ecouteComptee = true;
  changerInfos(piste, { ecoutes: piste.ecoutes + 1, derniere: Date.now() }).then(() => majLigne(piste));
}

/* ---------- Menu d'un morceau ---------- */

let pisteDuMenu = null;
let vueDuMenu = null;

function ouvrirMenu(piste, v = null) {
  pisteDuMenu = piste;
  vueDuMenu = v;
  $('menu-titre').textContent = piste.nom;
  $('menu-artiste').textContent = piste.artistes || 'Artiste inconnu';
  $('menu-image').src = imageDe(piste);
  $('menu-favori').lastChild.textContent = piste.favori ? 'Retirer des favoris' : 'Ajouter aux favoris';
  changerIcone($('menu-favori'), piste.favori ? 'coeur-plein' : 'coeur');
  $('menu-ensuite').hidden = $('menu-file').hidden = piste.id === courantId;
  $('menu-retirer').hidden = !playlistDe(v);
  $('menu-couper').lastChild.textContent = debutDe(piste) || finDe(piste) ? 'Changer la coupure' : 'Couper le début ou la fin';
  $('menu').showModal();
}

/* ---------- Playlists ---------- */

async function creerPlaylist() {
  const nom = await demanderNom();
  if (!nom) return null;
  const playlist = { id: `p${Date.now()}`, nom, morceaux: [] };
  playlists.push(playlist);
  await garderPlaylists();
  return playlist;
}

async function creerEtOuvrir() {
  const playlist = await creerPlaylist();
  if (!playlist) return;
  ouvrirVue(playlist.id);
  confirme(`Playlist « ${playlist.nom} » créée`);
}

async function retirerDe(playlist, id) {
  playlist.morceaux = playlist.morceaux.filter((x) => x !== id);
  await garderPlaylists();
  dessiner();
  confirme(`Retiré de « ${playlist.nom} »`);
}

function ligneACocher(visuel, texte, coche, action) {
  const ligne = element('label', 'coche');
  const c = element('input');
  c.type = 'checkbox';
  c.checked = coche;
  c.onchange = () => action(c.checked);
  ligne.append(visuel, texte, c);
  return ligne;
}

const ranger = async (playlist, id, dedans) => {
  if (!dedans) return retirerDe(playlist, id);
  playlist.morceaux.push(id);
  await garderPlaylists();
  confirme(`Ajouté à « ${playlist.nom} »`);
};

// Un morceau, toutes les playlists.
function afficherChoix() {
  const { id } = pisteDuMenu;
  $('choix-liste').replaceChildren(...playlists.map((p) => ligneACocher(
    mosaique(element('span', 'mosaique'), pistesDe(p.id)), element('span', 'nom', p.nom),
    p.morceaux.includes(id), (dedans) => ranger(p, id, dedans)
  )));
}

// Une playlist, tous les morceaux.
function ouvrirSelection() {
  const playlist = playlistDe(vue);
  $('selection-liste').replaceChildren(...[...pistes].sort((a, b) => comparer(a.nom, b.nom)).map((p) => {
    const ligne = ligneACocher(image(imageDe(p)), textes(p.nom, p.artistes), playlist.morceaux.includes(p.id), (dedans) => ranger(playlist, p.id, dedans));
    ligne.dataset.id = p.id;
    return ligne;
  }));
  $('selection-filtre').value = '';
  $('selection').showModal();
  $('selection').scrollTop = 0;
}

// Cache les lignes au lieu de les refaire : les cases cochées ne bougent pas.
function filtrerSelection() {
  const mots = sansAccents($('selection-filtre').value).split(/\s+/).filter(Boolean);
  document.querySelectorAll('#selection-liste .coche').forEach((ligne) => {
    const texte = trouver(Number(ligne.dataset.id)) ? texteDePiste(trouver(Number(ligne.dataset.id))) : '';
    ligne.hidden = !mots.every((mot) => texte.includes(mot));
  });
}

async function optionsDeLaVue() {
  const playlist = playlistDe(vue);
  const choix = [];
  if (playlist || vue === 'favoris') choix.push({ valeur: 'trier', texte: 'Trier', ic: 'tri' });
  if (pistesDe(vue).length) choix.push({ valeur: 'choisir', texte: 'Choisir plusieurs musiques', ic: 'coche' });
  if (playlist) {
    choix.push({ valeur: 'renommer', texte: 'Renommer', ic: 'crayon' },
      { valeur: 'supprimer', texte: 'Supprimer la playlist', ic: 'corbeille', danger: true });
  }
  const action = await proposer(nomDeVue(vue), choix);
  if (action === 'trier') return trier(vue);
  if (action === 'choisir') return commencerSelection();
  if (action === 'renommer') {
    const nom = await demanderNom(playlist.nom);
    if (!nom) return;
    playlist.nom = nom;
    await garderPlaylists();
    dessiner();
    confirme('Playlist renommée');
  }
  if (action === 'supprimer') {
    if (!await confirmer(`Supprimer « ${playlist.nom} » ?`, 'Les musiques restent dans l’appli.', 'Supprimer la playlist')) return;
    playlists.splice(playlists.indexOf(playlist), 1);
    delete prefs.tris[playlist.id];
    garderPrefs();
    await garderPlaylists();
    allerA('playlists');
    confirme('Playlist supprimée');
  }
}

function ligneDeplacable(piste, playlist) {
  const ligne = element('li');
  ligne.dataset.id = piste.id;
  ligne.dataset.vue = playlist.id;
  const enlever = boutonIcone('moins', `Retirer ${piste.nom}`, 'rond enlever');
  enlever.onclick = () => retirerDe(playlist, piste.id);
  const corps = element('span', 'morceau');
  corps.append(image(imageDe(piste)), textes(piste.nom, infosDe(piste, playlist.id)));
  const poignee = boutonIcone('poignee', `Déplacer ${piste.nom}`, 'rond poignee');
  poignee.onpointerdown = (e) => glisser(e, ligne, poignee, playlist);
  ligne.append(enlever, corps, poignee);
  return ligne;
}

// On déplace les voisins autour du morceau tenu : le déplacer lui-même couperait le geste.
function glisser(depart, ligne, poignee, playlist) {
  depart.preventDefault();
  poignee.setPointerCapture(depart.pointerId);
  ligne.classList.add('saisie');
  const ecran = $('page-detail');
  const milieu = (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
  poignee.onpointermove = (e) => {
    const bords = ecran.getBoundingClientRect();
    if (e.clientY < bords.top + 70) ecran.scrollTop -= 10;
    if (e.clientY > bords.bottom - 70) ecran.scrollTop += 10;
    while (ligne.nextElementSibling && e.clientY > milieu(ligne.nextElementSibling)) ligne.before(ligne.nextElementSibling);
    while (ligne.previousElementSibling && e.clientY < milieu(ligne.previousElementSibling)) ligne.after(ligne.previousElementSibling);
  };
  poignee.onpointerup = poignee.onpointercancel = () => {
    poignee.onpointermove = poignee.onpointerup = poignee.onpointercancel = null;
    ligne.classList.remove('saisie');
    const avant = playlist.morceaux.join();
    playlist.morceaux = [...ligne.parentNode.children].map((l) => Number(l.dataset.id));
    if (playlist.morceaux.join() !== avant) garderPlaylists().then(() => confirme('Nouvel ordre enregistré'));
  };
}

/* ---------- Modifier les infos ---------- */

// Une photo de l'iPhone est très lourde : on la réduit avant de la garder.
async function reduireImage(fichier) {
  const bitmap = await createImageBitmap(fichier);
  const echelle = Math.min(1, 600 / Math.max(bitmap.width, bitmap.height));
  const toile = element('canvas');
  toile.width = Math.round(bitmap.width * echelle);
  toile.height = Math.round(bitmap.height * echelle);
  toile.getContext('2d').drawImage(bitmap, 0, 0, toile.width, toile.height);
  return new Promise((resoudre) => toile.toBlob(resoudre, 'image/jpeg', 0.85));
}

function ouvrirEdition(piste) {
  let nouvelle = null;
  $('edit-titre').value = piste.nom;
  $('edit-artistes').value = piste.artistes;
  $('edit-album').value = piste.album;
  $('edit-image').value = '';
  $('edit-apercu').src = grandeImageDe(piste);
  $('edit-image').onchange = async () => {
    const fichier = $('edit-image').files[0];
    if (!fichier) return;
    try {
      nouvelle = await reduireImage(fichier);
      $('edit-apercu').src = URL.createObjectURL(nouvelle);
    } catch { dire('Cette image est illisible.'); }
  };
  $('edition').returnValue = '';
  $('edition').onclose = async () => {
    if ($('edit-apercu').src.startsWith('blob:') && nouvelle) URL.revokeObjectURL($('edit-apercu').src);
    if ($('edition').returnValue !== 'ok' || !trouver(piste.id)) return;
    const changements = {
      titre: $('edit-titre').value.trim(),
      artistes: $('edit-artistes').value.split(',').map((a) => a.trim()).filter(Boolean).join(', '),
      album: $('edit-album').value.trim()
    };
    if (nouvelle) Object.assign(changements, { image: nouvelle, petite: await miniature(nouvelle) });
    await changerInfos(piste, changements);
    confirme('Modifications enregistrées');
    dessiner();
    majCourant();
  };
  $('edition').showModal();
}

/* ---------- Sauvegarde ---------- */

// Les identifiants changent après une réinstallation : on reconnaît un morceau à son fichier.
const empreinte = (piste) => `${piste.original}|${piste.blob.size}`;

function contenuSauvegarde() {
  return {
    appli: 'ma-musique',
    morceaux: pistes.map((p) => {
      const { id, image: photo, vignette, petite, fiche, ...infos } = p.infos;
      return { fichier: empreinte(p), ...infos };
    }),
    playlists: playlists.map((l) => ({ nom: l.nom, morceaux: l.morceaux.map(trouver).filter(Boolean).map(empreinte) }))
  };
}

async function restaurer(texte) {
  const s = JSON.parse(texte);
  if (s.appli !== 'ma-musique') throw new Error('autre fichier');
  const parEmpreinte = new Map(pistes.map((p) => [empreinte(p), p]));
  let retrouves = 0;
  for (const { fichier, ...infos } of s.morceaux) {
    const piste = parEmpreinte.get(fichier);
    if (!piste) continue;
    retrouves++;
    if (Object.keys(infos).length) await changerInfos(piste, infos);
  }
  // Une playlist du même nom est complétée, jamais effacée.
  for (const { nom, morceaux } of s.playlists) {
    let playlist = playlists.find((l) => l.nom === nom);
    if (!playlist) playlists.push(playlist = { id: `p${Date.now()}-${playlists.length}`, nom, morceaux: [] });
    for (const piste of morceaux.map((f) => parEmpreinte.get(f)).filter(Boolean)) {
      if (!playlist.morceaux.includes(piste.id)) playlist.morceaux.push(piste.id);
    }
  }
  await garderPlaylists();
  dessiner();
  majCourant();
  return retrouves;
}

async function sauvegarder() {
  const fichier = new File([JSON.stringify(contenuSauvegarde())], 'ma-musique-sauvegarde.json', { type: 'application/json' });
  // Sur iPhone, la feuille de partage permet « Enregistrer dans Fichiers ».
  if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
    try { await navigator.share({ files: [fichier] }); return confirme('Sauvegarde enregistrée'); }
    catch (erreur) { if (erreur.name === 'AbortError') return; }
  }
  const lien = element('a');
  lien.href = URL.createObjectURL(fichier);
  lien.download = fichier.name;
  lien.click();
  setTimeout(() => URL.revokeObjectURL(lien.href), 10000);
  confirme('Sauvegarde enregistrée');
}

/* ---------- Branchements ---------- */

$('accueil-hasard').onclick = () => toutLire(true, 'tous');
document.querySelectorAll('[data-vue]').forEach((b) => { b.onclick = () => ouvrirVue(b.dataset.vue); });

$('chercher').oninput = (e) => {
  recherches = e.target.value.trim();
  deplies = new Set();
  $('page-recherche').scrollTop = 0;
  dessiner();
};
$('chercher-vider').onclick = () => { $('chercher').value = ''; $('chercher').oninput({ target: $('chercher') }); $('chercher').focus(); };
$('chercher').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
// Faire défiler les résultats range le clavier.
$('resultats').addEventListener('touchmove', () => $('chercher').blur(), { passive: true });

$('recherche').oninput = (e) => { recherche = e.target.value.trim(); dessiner(); };
$('recherche-vider').onclick = () => { $('recherche').value = recherche = ''; dessiner(); };
$('recherche').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
document.querySelectorAll('[data-rayon]').forEach((b) => { b.onclick = () => { rayon = b.dataset.rayon; dessiner(); }; });
$('tri').onclick = () => trier('tous');
$('choisir').onclick = commencerSelection;
$('selection-filtre').oninput = filtrerSelection;
$('selection-filtre').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
$('tout').onclick = () => toutLire(false, 'tous', true);
$('hasard').onclick = () => toutLire(true, 'tous', true);

$('nouvelle').onclick = $('nouvelle-grand').onclick = creerEtOuvrir;
$('detail-retour').onclick = () => allerA(retour);
$('detail-options').onclick = optionsDeLaVue;
$('detail-tout').onclick = () => toutLire(false, vue);
$('detail-hasard').onclick = () => toutLire(true, vue);
$('detail-ajouter').onclick = ouvrirSelection;
$('selection').onclose = dessiner;
$('detail-modifier').onclick = () => {
  reorganiser = !reorganiser;
  // On ne peut déplacer que dans l'ordre de la playlist.
  if (reorganiser && triDe(vue) !== 'ajout') { prefs.tris[vue] = 'ajout'; garderPrefs(); }
  dessiner();
};

$('menu-ensuite').onclick = () => { $('menu').close(); mettreEnFile(pisteDuMenu.id, true); };
$('menu-file').onclick = () => { $('menu').close(); mettreEnFile(pisteDuMenu.id, false); };
$('menu-favori').onclick = () => { $('menu').close(); basculerFavori(pisteDuMenu); };
$('menu-playlists').onclick = async () => {
  $('menu').close();
  if (playlists.length) { afficherChoix(); $('choix').showModal(); }
  else $('choix-nouvelle').onclick();
};
$('menu-modifier').onclick = () => { $('menu').close(); ouvrirEdition(pisteDuMenu); };
$('menu-couper').onclick = () => { $('menu').close(); ouvrirCoupe(pisteDuMenu); };
$('menu-copier').onclick = () => { $('menu').close(); copierFichiers([pisteDuMenu]); };
$('menu-retirer').onclick = () => { $('menu').close(); retirerDe(playlistDe(vueDuMenu), pisteDuMenu.id); };
$('menu-supprimer').onclick = () => { $('menu').close(); supprimer(pisteDuMenu); };
$('choix').onclose = dessiner;
$('choix-nouvelle').onclick = async () => {
  const playlist = await creerPlaylist();
  if (!playlist) return;
  playlist.morceaux.push(pisteDuMenu.id);
  await garderPlaylists();
  if ($('choix').open) afficherChoix();
  else dessiner();
  confirme(`Ajouté à « ${playlist.nom} »`);
};
$('coeur').onclick = () => { const piste = trouver(courantId); if (piste) basculerFavori(piste); };
$('sauvegarder').onclick = sauvegarder;
$('restaurer').onchange = async (e) => {
  const fichier = e.target.files[0];
  e.target.value = '';
  if (!fichier) return;
  try { confirme(`Sauvegarde restaurée : ${pluriel(await restaurer(await fichier.text()), 'musique')} à jour`); }
  catch { dire('Ce fichier n’est pas une sauvegarde de Ma Musique.'); }
};

/* ---------- Démarrage ---------- */

(async () => {
  $('reprise').checked = prefs.reprise;
  reglerAleatoire(prefs.aleatoire);
  reglerRepetition(prefs.repetition);
  reglerVitesse(prefs.vitesse);
  allerA('accueil');
  afficherJournal();
  noter('ouverture de l\'appli');
  try {
    base = await ouvrirBase();
    await charger();
    reprendre();
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
    await recevoir({ discret: true });
  } catch (erreur) {
    dire('Impossible d\'accéder au stockage du téléphone.');
    noter(`stockage indisponible (${erreur && erreur.name})`);
  }
})();
