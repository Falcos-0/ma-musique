'use strict';

// Ajout de musiques. Deux façons de les préparer :
// - avec ce téléphone : l'appli ouvre a-Shell, qui lance « telephone/ma_musique.py » ;
// - avec le PC : l'appli dépose une demande (un lien) dans le dépôt privé, que le PC lit.
// Dans les deux cas, la musique arrive dans le dépôt privé ; l'appli la récupère et l'efface.

// Chaque copie de l'appli va avec le dépôt privé de son propriétaire : « nom.github.io » → « nom/ma-musique-prive ».
const COMPTE = location.hostname.match(/^([\w-]+)\.github\.io$/)?.[1] || 'Falcos-0';
const DEPOT = `https://api.github.com/repos/${COMPTE}/ma-musique-prive`;
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac' };
const CLE_GITHUB = 'cle-github';
const CLE_RECUS = 'recus';   // morceaux stockés mais pas encore effacés du dépôt

let reception = false;
let prochaine = null;

async function demander(url, format = 'application/vnd.github+json', options = {}) {
  const reponse = await fetch(url, {
    cache: 'no-store',
    ...options,
    headers: { Authorization: `Bearer ${localStorage.getItem(CLE_GITHUB)}`, Accept: format }
  });
  if (!reponse.ok) throw Object.assign(new Error(`HTTP ${reponse.status}`), { statut: reponse.status });
  return reponse;
}

const adresse = (dossier, nom) => `${DEPOT}/contents/${dossier}${nom ? `/${encodeURIComponent(nom)}` : ''}`;
const lireJson = async (fichier) => (await demander(fichier.url, 'application/vnd.github.raw+json')).json();

async function lister(dossier) {
  try {
    const liste = await (await demander(adresse(dossier))).json();
    return liste.filter((f) => f.type === 'file');
  } catch (erreur) {
    // Dossier absent : il est vide. Une clé sans accès au dépôt répond aussi 404.
    if (erreur.statut !== 404) throw erreur;
    await demander(DEPOT);
    return [];
  }
}

// Renvoie faux si la clé ne permet que de lire.
async function effacer(dossier, fichier) {
  try {
    await demander(adresse(dossier, fichier.name), undefined,
      { method: 'DELETE', body: JSON.stringify({ message: 'reçu', sha: fichier.sha }) });
    return true;
  } catch (erreur) {
    if (erreur.statut === 403) return false;
    return true;   // déjà effacé ou dépôt occupé : on réessaiera au prochain passage
  }
}

async function ajouterALaPlaylist(nom, id) {
  let playlist = playlists.find((p) => p.nom === nom);
  if (!playlist) playlists.push(playlist = { id: `p${Date.now()}`, nom, morceaux: [] });
  if (!playlist.morceaux.includes(id)) playlist.morceaux.push(id);
  await garderPlaylists();
  dessiner();
}

/* ---------- Réception ---------- */

async function recevoirMusiques() {
  const fichiers = await lister('musiques');
  const recus = new Set(JSON.parse(localStorage.getItem(CLE_RECUS) || '[]'));
  const garderRecus = () => localStorage.setItem(CLE_RECUS, JSON.stringify([...recus]));
  const extension = (f) => f.name.split('.').pop().toLowerCase();
  const audios = fichiers.filter((f) => TYPES[extension(f)]);
  const nouveaux = audios.filter((f) => !recus.has(f.sha)).length;
  let n = 0;
  let doubles = 0;
  let lectureSeule = false;
  // Trois téléchargements d'avance ; le rangement reste dans l'ordre, un morceau à la fois.
  const avance = new Map();
  const telecharger = (f) => {
    if (!avance.has(f.sha)) {
      const p = demander(f.url, 'application/vnd.github.raw+json').then((r) => r.arrayBuffer());
      p.catch(() => {});   // l'erreur est traitée quand vient le tour du morceau
      avance.set(f.sha, p);
    }
    return avance.get(f.sha);
  };
  const aRecevoir = audios.filter((f) => !recus.has(f.sha));
  for (const f of audios) {
    const annexe = fichiers.find((x) => x.name === `${f.name}.json`);
    if (!recus.has(f.sha)) {
      dire(`Réception ${n + 1} sur ${nouveaux}…`);
      const rang = aRecevoir.indexOf(f);
      aRecevoir.slice(rang, rang + 3).forEach(telecharger);
      const { playlist, lien: video } = annexe ? await lireJson(annexe) : {};
      const lien = /^[\w-]{11}$/.test(video || '') ? video : '';
      // La même vidéo est déjà là : inutile d'en garder deux copies.
      const deja = lien && pistes.find((p) => p.infos.lien === lien);
      const octets = !deja && await telecharger(f);
      avance.delete(f.sha);
      const morceau = !deja && {
        nom: f.name.replace(/\.[^.]+$/, ''),
        blob: new Blob([octets], { type: TYPES[extension(f)] }),
        ajoute: Date.now()
      };
      if (morceau) morceau.id = await transaction('readwrite', (s) => s.add(morceau));
      recus.add(f.sha);
      garderRecus();
      const piste = deja || ajouter(morceau);
      if (deja) doubles++;
      else {
        n++;
        if (lien) await changerInfos(piste, { lien });
        await reprendreArrivee(piste);
        preparation = preparation.then(() => nettoyerArrivee(piste)).catch(() => {});
      }
      if (playlist) await ajouterALaPlaylist(playlist, piste.id);
    }
    // Le morceau est sur le téléphone : il n'a plus rien à faire sur GitHub.
    if (await effacer('musiques', f)) {
      recus.delete(f.sha);
      garderRecus();
      if (annexe) await effacer('musiques', annexe);
    } else lectureSeule = true;
  }
  return { n, doubles, lectureSeule };
}

async function recevoirErreurs() {
  const messages = [];
  for (const f of await lister('erreurs')) {
    const { lien, message } = await lireJson(f);
    messages.push(`${lien} : ${message}`);
    noter(`demande ratée : ${lien} (${message})`);
    await effacer('erreurs', f);
  }
  return messages;
}

const APERCU_ATTENTE = 6;
const liensLus = new Map();   // demandes déjà lues : on ne les relit pas toutes les 20 secondes

async function afficherAttente() {
  const demandes = await lister('demandes');
  const lignes = [];
  for (const f of demandes.slice(0, APERCU_ATTENTE)) {
    if (!liensLus.has(f.sha)) liensLus.set(f.sha, (await lireJson(f)).lien);
    const lien = liensLus.get(f.sha);
    await lireTitreYouTube(videoDe(lien));
    lignes.push(titresYouTube.get(videoDe(lien))?.titre || lien);
  }
  if (demandes.length > APERCU_ATTENTE) lignes.push(`et ${pluriel(demandes.length - APERCU_ATTENTE, 'autre')}`);
  $('attente').replaceChildren(...lignes.map((texte) => element('li', '', texte)));
  $('en-attente').hidden = !lignes.length;
  return demandes.length;
}

// « discret » : vérification automatique, qui n'écrit un message que s'il y a du nouveau.
async function recevoir({ discret = false } = {}) {
  if (reception || !base || !localStorage.getItem(CLE_GITHUB)) return;
  reception = true;
  clearTimeout(prochaine);
  try {
    const { n, doubles, lectureSeule } = await recevoirMusiques();
    const ratees = await recevoirErreurs();
    const enAttente = await afficherAttente();
    const messages = [];
    if (n) messages.push(n > 1 ? `${n} nouvelles musiques reçues !` : 'Nouvelle musique reçue !');
    if (doubles) messages.push(doubles > 1 ? `${doubles} étaient déjà là.` : 'Ce son était déjà là.');
    if (ratees.length) messages.push(`Raté : ${ratees.join(' ; ')}`);
    if (lectureSeule) messages.push('Ta clé ne permet que de lire : donne-lui le droit « Contents : Read and write ».');
    if (messages.length) dire(messages.join(' '));
    else if (!discret) dire('Tout est à jour');
    if (n) noter(`réception : ${n} musique(s)`);
    // Tant qu'une demande attend, on revient voir tant que l'appli est à l'écran.
    if (enAttente) prochaine = setTimeout(verifierArrivees, 20000);
  } catch (erreur) {
    if (!discret) {
      dire([401, 403, 404].includes(erreur.statut)
        ? 'La clé GitHub est refusée. Vérifie-la (dépôt choisi, droit « Contents »).'
        : 'Réception impossible pour le moment (pas d\'internet ?).');
    }
    noter(`réception ratée (${erreur.statut || erreur.name})`);
    return erreur.statut;
  } finally {
    reception = false;
  }
}

function verifierArrivees() {
  if (document.visibilityState === 'visible') recevoir({ discret: true });
}

/* ---------- Envoi d'une demande ---------- */

// GitHub attend le contenu en base64, accents compris.
const enBase64 = (texte) => btoa(String.fromCharCode(...new TextEncoder().encode(texte)));

// Tous les liens du texte, chacun une fois. « Partager » colle parfois le titre avec le lien,
// et deux liens collés à la suite n'ont parfois aucun espace entre eux.
function liensYouTube(texte) {
  const trouves = texte.replace(/https:/g, ' https:').match(/https:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\/[^\s,;]+/g);
  return [...new Set(trouves || [])];
}

let destination = '';   // nom de la playlist où ranger la prochaine musique

function afficherDestination() {
  $('destination-nom').textContent = destination || 'Aucune playlist';
}

async function choisirDestination() {
  const choix = [
    { valeur: '', texte: 'Aucune playlist' },
    ...playlists.map((p) => ({ valeur: p.nom, texte: p.nom })),
    { valeur: null, texte: 'Nouvelle playlist', ic: 'plus' }
  ];
  const valeur = await proposer('Ranger la musique dans', choix, destination);
  if (valeur === undefined) return;
  destination = valeur === null ? await demanderNom() || destination : valeur;
  afficherDestination();
}

const MOYENS = { telephone: 'Ce téléphone', pc: 'Mon PC' };

function afficherMoyen() {
  $('moyen-nom').textContent = MOYENS[prefs.moyen] || MOYENS.pc;
}

async function choisirMoyen() {
  const choix = Object.entries(MOYENS).map(([valeur, texte]) => ({ valeur, texte }));
  const valeur = await proposer('Télécharger avec', choix, prefs.moyen || 'pc');
  if (valeur === undefined) return;
  prefs.moyen = valeur;
  garderPrefs();
  dessiner();
}

const ouvrirAShell = (argument) => {
  location.href = `ashell:${encodeURIComponent(`python ~/Documents/ma_musique.py ${argument}`)}`;
};

// Un seul mot codé : ni espace ni guillemet, donc rien que a-Shell puisse mal comprendre.
const codePourAShell = (lien, playlist) =>
  enBase64(JSON.stringify({ lien, playlist })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function viderLien() {
  $('lien').value = '';
  $('lien-aide').hidden = true;
}

async function envoyerDemande() {
  let liens = liensYouTube($('lien').value);
  if (!liens.length) return dire('Colle d’abord un lien YouTube');
  // Avec le téléphone, on n'attend rien : iOS n'ouvre a-Shell que juste après le toucher.
  if (prefs.moyen !== 'telephone') await examen;
  const connus = liens.map((l) => ({ lien: l, ...dejaLa(l) })).filter((c) => c.piste);
  if (connus.length) {
    const restants = await ecarterDejaLa(liens, connus);
    if (!restants) return;
    liens = restants;
    if (!liens.length) return viderLien();
  }
  const lien = liens.join(' ');
  const playlist = destination;
  if (prefs.moyen === 'telephone') {
    viderLien();
    noter(`envoyé à a-Shell : ${lien}`);
    return ouvrirAShell(codePourAShell(lien, playlist));
  }
  $('envoyer').disabled = true;
  try {
    const heure = Date.now();
    for (const [i, l] of liens.entries()) {
      await demander(adresse('demandes', `${heure + i}.json`), undefined, {
        method: 'PUT',
        body: JSON.stringify({ message: 'demande', content: enBase64(JSON.stringify({ lien: l, playlist })) })
      });
      // Un lien envoyé quitte le champ : en cas de coupure, on ne renvoie que le reste.
      $('lien').value = liens.slice(i + 1).join(' ');
    }
    viderLien();
    noter(`demande envoyée : ${lien}`);
    await recevoir({ discret: true });
    dire(liens.length > 1 ? `C’est parti pour ${liens.length} liens ! Les musiques arrivent dès que ton PC les a préparées.`
      : 'C’est parti ! La musique arrive dès que ton PC l’a préparée.');
  } catch (erreur) {
    dire([401, 403, 404].includes(erreur.statut)
      ? 'Envoi refusé : ta clé doit avoir le droit « Contents : Read and write ».'
      : 'Envoi impossible pour le moment (pas d\'internet ?).');
    noter(`demande ratée à l'envoi (${erreur.statut || erreur.name})`);
  } finally {
    $('envoyer').disabled = false;
  }
}

/* ---------- Branchements ---------- */

$('destination').onclick = choisirDestination;
$('moyen').onclick = choisirMoyen;
$('mise-a-jour').onclick = () => ouvrirAShell('maj');
$('raccourci-copier').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('raccourci-texte').textContent);
    confirme('Texte copié');
  } catch { dire('Copie impossible : garde le doigt appuyé sur le texte pour le copier.'); }
};
$('envoyer').onclick = envoyerDemande;
$('coller').onclick = async () => {
  try {
    const texte = await navigator.clipboard.readText();
    // Coller un lien après l'autre les ajoute.
    $('lien').value = [...new Set([...liensYouTube($('lien').value), ...liensYouTube(texte)])].join(' ') || texte;
    examinerLiens();
  } catch {
    $('lien').focus();   // refusé : on colle à la main
  }
};
$('relier').onclick = async () => {
  const saisie = $('cle').value.trim();
  if (!saisie) return dire('Colle d’abord ta clé');
  localStorage.setItem(CLE_GITHUB, saisie);
  // Un dépôt public montrerait les musiques à tout le monde : on ne s'en sert pas.
  if (await demander(DEPOT).then((r) => r.json()).then((d) => d.private === false, () => false)) {
    localStorage.removeItem(CLE_GITHUB);
    return dire('Ton dépôt « ma-musique-prive » est public. Rends-le privé sur GitHub, puis recommence.');
  }
  const refus = await recevoir();
  if ([401, 403, 404].includes(refus)) localStorage.removeItem(CLE_GITHUB);
  else {
    $('cle').value = '';
    verifierSauvegarde();   // réinstallation : une sauvegarde attend peut-être
  }
  dessiner();
};
$('recevoir').onclick = () => recevoir();
$('oublier').onclick = async () => {
  if (!await confirmer('Oublier la clé ?', 'Pour ajouter des musiques par lien, il faudra la coller à nouveau.', 'Oublier la clé')) return;
  localStorage.removeItem(CLE_GITHUB);
  confirme('Clé effacée de ce téléphone');
  dessiner();
};
document.addEventListener('visibilitychange', verifierArrivees);
