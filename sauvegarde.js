'use strict';

// Sauvegarde : playlists, favoris, écoutes, titres et liens YouTube (jamais les fichiers audio).
// - toute seule, dans « sauvegarde/ » du dépôt privé, un fichier par jour, les 5 derniers gardés ;
// - à la main, dans un fichier.
// Après une réinstallation, on la reprend, puis on retélécharge les musiques grâce à leurs liens.

const CLE_SAUVEGARDE = 'sauvegarde';       // { quand, signature } du dernier envoi
const JOURS_GARDES = 5;
const REPOS = 5 * 60000;                   // au plus un envoi toutes les 5 minutes
const UN_JOUR = /^\d{4}-\d\d-\d\d\.json$/;

let attendues = null;   // sauvegarde reprise dont des musiques manquent encore : { morceaux, playlists, demande }

/* ---------- Contenu ---------- */

// Les identifiants changent après une réinstallation : on reconnaît un morceau à son fichier ou à sa vidéo.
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

// Le morceau de la sauvegarde qui correspond à cette musique : même fichier, même vidéo ou même nom.
function correspondant(piste, morceaux) {
  const nomDe = (m) => m.fichier.slice(0, m.fichier.lastIndexOf('|'));
  return morceaux.find((m) => m.fichier === empreinte(piste))
    || (piste.infos.lien && morceaux.find((m) => m.lien === piste.infos.lien))
    || morceaux.find((m) => nomDe(m) === piste.original);
}

/* ---------- Reprise ---------- */

const garderAttendues = () => transaction('readwrite',
  (s) => (attendues ? s.put({ id: 'attendues', ...attendues }) : s.delete('attendues')), 'infos');

// Remet la musique dans ses playlists, à sa place parmi celles qui y sont déjà.
function remettreDansPlaylists(piste, fichier, sauvees, idDe) {
  for (const { nom, morceaux } of sauvees) {
    const rang = morceaux.indexOf(fichier);
    if (rang < 0) continue;
    let playlist = playlists.find((l) => l.nom === nom);
    if (!playlist) playlists.push(playlist = { id: `p${Date.now()}-${playlists.length}`, nom, morceaux: [] });
    if (playlist.morceaux.includes(piste.id)) continue;
    const avant = morceaux.slice(0, rang).reverse().map((f) => playlist.morceaux.indexOf(idDe.get(f))).find((i) => i >= 0);
    playlist.morceaux.splice(avant === undefined ? 0 : avant + 1, 0, piste.id);
  }
}

// Renvoie le nombre de musiques retrouvées ; les autres sont attendues (voir « attendues »).
async function restaurer(texte) {
  const s = JSON.parse(texte);
  if (s.appli !== 'ma-musique') throw new Error('autre fichier');
  const restants = new Set(s.morceaux);
  const idDe = new Map();
  const trouvees = [];
  for (const piste of pistes) {
    const m = correspondant(piste, [...restants]);
    if (!m) continue;
    restants.delete(m);
    idDe.set(m.fichier, piste.id);
    trouvees.push([piste, m]);
  }
  for (const [piste, { fichier, ...infos }] of trouvees) {
    if (Object.keys(infos).length) await changerInfos(piste, infos);
  }
  // Une playlist du même nom est complétée, jamais effacée.
  for (const { nom, morceaux } of s.playlists) {
    let playlist = playlists.find((l) => l.nom === nom);
    if (!playlist) playlists.push(playlist = { id: `p${Date.now()}-${playlists.length}`, nom, morceaux: [] });
    for (const id of morceaux.map((f) => idDe.get(f)).filter(Boolean)) {
      if (!playlist.morceaux.includes(id)) playlist.morceaux.push(id);
    }
  }
  await garderPlaylists();
  attendues = restants.size ? { morceaux: [...restants], playlists: s.playlists, places: [...idDe] } : null;
  await garderAttendues();
  dessiner();
  majCourant();
  return trouvees.length;
}

// Une musique arrive : si la sauvegarde l'attendait, elle retrouve ses infos et ses playlists.
async function reprendreArrivee(piste) {
  const m = attendues && correspondant(piste, attendues.morceaux);
  if (!m) return;
  const { fichier, ...infos } = m;
  await changerInfos(piste, infos);
  const idDe = new Map(attendues.places);
  remettreDansPlaylists(piste, fichier, attendues.playlists, idDe);
  await garderPlaylists();
  attendues.places.push([fichier, piste.id]);
  attendues.morceaux = attendues.morceaux.filter((x) => x !== m);
  if (!attendues.morceaux.length) attendues = null;
  await garderAttendues();
}

/* ---------- Retélécharger ce qui manque ---------- */

const PAR_FOIS = 20;   // avec le téléphone, a-Shell doit rester à l'écran : on y va par petits paquets

// Dépose toutes les demandes d'un coup : cent fichiers un par un prendraient plusieurs minutes.
async function deposerDemandes(liens) {
  const lire = async (chemin, options) => (await demander(`${DEPOT}/git/${chemin}`, undefined, options)).json();
  const envoyer = (chemin, corps, method = 'POST') => lire(chemin, { method, body: JSON.stringify(corps) });
  for (let essai = 1; ; essai++) {
    const tete = (await lire('ref/heads/main')).object.sha;
    const heure = Date.now();
    const arbre = await envoyer('trees', {
      base_tree: (await lire(`commits/${tete}`)).tree.sha,
      tree: liens.map((lien, i) => ({ path: `demandes/${heure + i}.json`, mode: '100644', type: 'blob', content: JSON.stringify({ lien, playlist: '' }) }))
    });
    const { sha } = await envoyer('commits', { message: 'demandes', tree: arbre.sha, parents: [tete] });
    try {
      return await envoyer('refs/heads/main', { sha }, 'PATCH');
    } catch (erreur) {
      if (essai >= 3 || ![409, 422].includes(erreur.statut)) throw erreur;   // quelqu'un a écrit entre-temps
    }
  }
}

const aRetelecharger = () => (attendues?.morceaux || []).filter((m) => m.lien);

async function retelecharger() {
  const liens = aRetelecharger().map((m) => `https://youtu.be/${m.lien}`);
  if (!liens.length) return;
  if (!localStorage.getItem(CLE_GITHUB)) return dire('Colle d’abord ta clé GitHub, dans « Ajout par lien ».');
  if (prefs.moyen === 'telephone') {
    return ouvrirAShell(codePourAShell(liens.slice(0, PAR_FOIS).join(' '), ''));
  }
  if (attendues.demande && !await confirmer('Les redemander ?', 'Ton PC a déjà reçu ces demandes. Attends un peu s’il vient d’être allumé.', 'Redemander')) return;
  try {
    await deposerDemandes(liens);
    attendues.demande = Date.now();
    await garderAttendues();
    dessiner();
    confirme(`${pluriel(liens.length, 'musique')} ${liens.length > 1 ? 'demandées' : 'demandée'} au PC`);
    recevoir({ discret: true });
  } catch (erreur) {
    noter(`retéléchargement refusé (${erreur.statut || erreur.name})`);
    dire('Envoi impossible pour le moment (pas d’internet ?).');
  }
}

async function apresReprise(n) {
  const manquantes = attendues?.morceaux.length || 0;
  const possibles = aRetelecharger().length;
  if (!possibles) {
    confirme(`Sauvegarde restaurée : ${pluriel(n, 'musique')} à jour`);
    return;
  }
  const oui = await proposer(`${pluriel(manquantes, 'musique')} de la sauvegarde ${manquantes > 1 ? 'ne sont' : 'n’est'} pas sur ce téléphone`, [
    { valeur: true, texte: possibles > 1 ? `Retélécharger les ${possibles} avec un lien` : 'La retélécharger', ic: 'actualiser' },
    { valeur: false, texte: 'Plus tard, depuis les Réglages', ic: 'horloge' }
  ]);
  if (oui) await retelecharger();
}

/* ---------- Sauvegarde automatique ---------- */

const etatSauvegarde = () => JSON.parse(localStorage.getItem(CLE_SAUVEGARDE) || 'null');
const autoVoulue = () => prefs.sauvegardeAuto !== false;
const versionsDe = (fichiers) => fichiers.filter((f) => UN_JOUR.test(f.name)).sort((a, b) => (a.name < b.name ? 1 : -1));
const jourLocal = () => new Date().toLocaleDateString('sv');   // 2026-12-24

let minuteurSauvegarde = null;
let sauvegardeEnCours = false;
let dernierEssai = 0;
let dejaPropose = false;

// Appelé à chaque changement : l'envoi part un peu après, une seule fois pour toute une série.
function programmerSauvegarde() {
  if (minuteurSauvegarde || !autoVoulue() || !localStorage.getItem(CLE_GITHUB)) return;
  const attente = Math.max(20000, dernierEssai + REPOS - Date.now());
  minuteurSauvegarde = setTimeout(() => { minuteurSauvegarde = null; sauvegarderAuto(); }, attente);
}

async function sauvegarderAuto() {
  if (sauvegardeEnCours || !chargee || !pistes.length || !autoVoulue() || !localStorage.getItem(CLE_GITHUB)) return;
  sauvegardeEnCours = true;
  dernierEssai = Date.now();
  try {
    const etat = etatSauvegarde();
    let texte = JSON.stringify(contenuSauvegarde());
    if (etat && etat.signature === tirage(texte)) return;
    const fichiers = await lister('sauvegarde');
    const versions = versionsDe(fichiers);
    // Téléphone neuf ou appli réinstallée : ne jamais écrire par-dessus avant d'avoir proposé de reprendre.
    if (!etat && versions.length) return void proposerReprise(versions);
    if (await rattraperLiens(fichiers)) texte = JSON.stringify(contenuSauvegarde());
    const nom = `${jourLocal()}.json`;
    const sha = versions.find((f) => f.name === nom)?.sha;
    await demander(adresse('sauvegarde', nom), undefined, {
      method: 'PUT', body: JSON.stringify({ message: 'sauvegarde', content: enBase64(texte), ...(sha && { sha }) })
    });
    localStorage.setItem(CLE_SAUVEGARDE, JSON.stringify({ quand: Date.now(), signature: tirage(texte) }));
    for (const f of versions.filter((x) => x.name !== nom).slice(JOURS_GARDES - 1)) await effacer('sauvegarde', f);
    if (page === 'reglages') dessinerSauvegarde();
  } catch (erreur) {
    noter(`sauvegarde automatique ratée (${erreur.statut || erreur.name})`);
    programmerSauvegarde();   // pas d'internet ou dépôt occupé : nouvel essai plus tard
  } finally {
    sauvegardeEnCours = false;
  }
}

// Les musiques arrivées avant la version 11 n'ont pas de lien : le PC peut en déposer la liste, une fois.
async function rattraperLiens(fichiers) {
  const f = fichiers.find((x) => x.name === 'liens.json');
  if (!f) return false;
  const liens = await lireJson(f);
  let n = 0;
  for (const piste of pistes) {
    const lien = liens[piste.original];
    if (piste.infos.lien || !/^[\w-]{11}$/.test(lien || '')) continue;
    await changerInfos(piste, { lien });
    n++;
  }
  await effacer('sauvegarde', f);
  noter(`liens YouTube retrouvés : ${n}`);
  return n > 0;
}

const texteDuJour = (nom) => new Date(`${nom.slice(0, 10)}T12:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

async function reprendreVersion(fichier) {
  dire('Lecture de la sauvegarde…');
  const texte = JSON.stringify(await lireJson(fichier));
  const n = await restaurer(texte);
  localStorage.setItem(CLE_SAUVEGARDE, JSON.stringify({ quand: Date.now(), signature: 0 }));
  await apresReprise(n);
}

async function choisirVersion(versions) {
  const f = await proposer('Reprendre la sauvegarde de', versions.map((x) => ({ valeur: x, texte: texteDuJour(x.name), ic: 'restaurer' })));
  if (f) await reprendreVersion(f);
}

// Proposé une fois par ouverture, sans jamais couper un autre panneau.
async function proposerReprise(versions) {
  if (dejaPropose || document.querySelector('dialog[open]')) return;
  dejaPropose = true;
  const choix = await proposer(`Une sauvegarde existe (${texteDuJour(versions[0].name)})`, [
    { valeur: 'oui', texte: 'La reprendre', ic: 'restaurer' },
    { valeur: 'non', texte: 'Repartir de zéro', ic: 'croix' }
  ]);
  try {
    if (choix === 'oui') await reprendreVersion(versions[0]);
    if (choix === 'non') {
      localStorage.setItem(CLE_SAUVEGARDE, JSON.stringify({ quand: 0, signature: 0 }));
      confirme('La sauvegarde repart de ce téléphone');
      programmerSauvegarde();
    }
  } catch { dire('Cette sauvegarde n’a pas pu être lue. Réessaie depuis les Réglages.'); }
}

// Appli vide avec une clé : rien à sauvegarder, mais peut-être tout à reprendre.
async function verifierSauvegarde() {
  if (!localStorage.getItem(CLE_GITHUB) || !autoVoulue()) return;
  if (pistes.length) return sauvegarderAuto();
  try {
    const versions = versionsDe(await lister('sauvegarde'));
    if (versions.length) await proposerReprise(versions);
  } catch { /* pas d'internet : on verra à la prochaine ouverture */ }
}

/* ---------- Réglages ---------- */

function dessinerSauvegarde() {
  const etat = etatSauvegarde();
  const reliee = !!localStorage.getItem(CLE_GITHUB);
  $('auto').checked = autoVoulue();
  $('auto-etat').textContent = !reliee ? 'Il faut d’abord relier ta clé GitHub'
    : !autoVoulue() ? 'Désactivée'
    : etat?.quand ? `Dernière : ${new Date(etat.quand).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`
    : 'Pas encore faite';
  $('reprendre').hidden = !reliee;
  const manquantes = attendues?.morceaux.length || 0;
  $('manquantes').hidden = !manquantes;
  if (!manquantes) return;
  const possibles = aRetelecharger().length;
  $('retelecharger').hidden = !possibles;
  $('retelecharger').querySelector('small').textContent = attendues.demande && prefs.moyen !== 'telephone' ? 'Déjà demandées au PC : elles arrivent peu à peu'
    : prefs.moyen === 'telephone' ? `Avec a-Shell, ${PAR_FOIS} à la fois` : 'Avec ton PC';
  $('manquantes-texte').textContent = `${pluriel(manquantes, 'musique')} de ta sauvegarde ${manquantes > 1 ? 'manquent' : 'manque'}`;
  $('manquantes-detail').textContent = possibles < manquantes ? `${manquantes - possibles} sans lien YouTube` : 'Elles reprendront leur place en arrivant';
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

$('sauvegarder').onclick = sauvegarder;
$('restaurer').onchange = async (e) => {
  const fichier = e.target.files[0];
  e.target.value = '';
  if (!fichier) return;
  let n;
  try { n = await restaurer(await fichier.text()); }
  catch { return dire('Ce fichier n’est pas une sauvegarde de Ma Musique.'); }
  await apresReprise(n);
};
$('auto').onchange = (e) => {
  prefs.sauvegardeAuto = e.target.checked;
  garderPrefs();
  dessinerSauvegarde();
  confirme(e.target.checked ? 'Sauvegarde automatique activée' : 'Sauvegarde automatique désactivée');
  if (e.target.checked) sauvegarderAuto();
};
$('reprendre').onclick = async () => {
  try {
    const versions = versionsDe(await lister('sauvegarde'));
    if (!versions.length) return dire('Aucune sauvegarde pour le moment.');
    await choisirVersion(versions);
  } catch { dire('Impossible de lire les sauvegardes pour le moment (pas d’internet ?).'); }
};
$('retelecharger').onclick = retelecharger;
$('manquantes-oublier').onclick = async () => {
  if (!await confirmer('Ne plus les attendre ?', 'Ces musiques ne seront plus proposées. Rien n’est effacé de ce téléphone.', 'Ne plus les attendre')) return;
  attendues = null;
  await garderAttendues();
  dessinerSauvegarde();
  confirme('C’est noté');
};
// Avant de quitter l'appli, on envoie ce qui attend encore.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && minuteurSauvegarde && Date.now() - dernierEssai > 60000) {
    clearTimeout(minuteurSauvegarde);
    minuteurSauvegarde = null;
    sauvegarderAuto();
  }
});
