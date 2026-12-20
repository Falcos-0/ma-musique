'use strict';

// Ajout de musiques : le téléphone dépose une demande (un lien) dans le dépôt privé, le programme du PC
// prépare la musique, puis le téléphone la récupère et l'efface du dépôt.

const DEPOT = 'https://api.github.com/repos/Falcos-0/ma-musique-prive';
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
  afficherVues();
  afficherListe();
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
  let lectureSeule = false;
  for (const f of audios) {
    const annexe = fichiers.find((x) => x.name === `${f.name}.json`);
    if (!recus.has(f.sha)) {
      $('message').textContent = `Réception ${n + 1} sur ${nouveaux}…`;
      const octets = await (await demander(f.url, 'application/vnd.github.raw+json')).arrayBuffer();
      const morceau = {
        nom: f.name.replace(/\.[^.]+$/, ''),
        blob: new Blob([octets], { type: TYPES[extension(f)] }),
        ajoute: Date.now()
      };
      const playlist = annexe && (await lireJson(annexe)).playlist;
      morceau.id = await transaction('readwrite', (s) => s.add(morceau));
      recus.add(f.sha);
      garderRecus();
      ajouter(morceau);
      if (playlist) await ajouterALaPlaylist(playlist, morceau.id);
      n++;
    }
    // Le morceau est sur le téléphone : il n'a plus rien à faire sur GitHub.
    if (await effacer('musiques', f)) {
      recus.delete(f.sha);
      garderRecus();
      if (annexe) await effacer('musiques', annexe);
    } else lectureSeule = true;
  }
  return { n, lectureSeule };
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

async function afficherAttente() {
  const demandes = await lister('demandes');
  const liens = [];
  for (const f of demandes) liens.push((await lireJson(f)).lien);
  const liste = $('attente');
  liste.textContent = '';
  liens.forEach((lien) => liste.append(element('li', 'aide', `En attente du PC : ${lien}`)));
  return liens.length;
}

// « discret » : vérification automatique, qui n'écrit un message que s'il y a du nouveau.
async function recevoir({ discret = false } = {}) {
  if (reception || !base || !localStorage.getItem(CLE_GITHUB)) return;
  reception = true;
  clearTimeout(prochaine);
  try {
    const { n, lectureSeule } = await recevoirMusiques();
    const ratees = await recevoirErreurs();
    const enAttente = await afficherAttente();
    const messages = [];
    if (n) messages.push(`${n} musique(s) reçue(s).`);
    if (ratees.length) messages.push(`Raté : ${ratees.join(' ; ')}`);
    if (lectureSeule) messages.push('Ta clé ne permet que de lire : donne-lui le droit « Contents : Read and write ».');
    if (messages.length) $('message').textContent = messages.join(' ');
    else if (!discret) $('message').textContent = 'Aucune nouvelle musique.';
    if (n) noter(`réception : ${n} musique(s)`);
    // Tant qu'une demande attend, on revient voir tant que l'appli est à l'écran.
    if (enAttente) prochaine = setTimeout(verifierArrivees, 20000);
  } catch (erreur) {
    if (!discret) {
      $('message').textContent = [401, 403, 404].includes(erreur.statut)
        ? 'La clé GitHub est refusée. Vérifie-la (dépôt choisi, droit « Contents »).'
        : 'Réception impossible pour le moment (pas d\'internet ?).';
    }
    noter(`réception ratée (${erreur.statut || erreur.name})`);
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

function lienYouTube(texte) {
  // Le bouton « Partager » colle parfois le titre avec le lien.
  const trouve = texte.match(/https:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\/\S+/);
  return trouve ? trouve[0] : null;
}

function afficherDestinations() {
  const choix = $('destination');
  const actuel = choix.value;
  choix.textContent = '';
  const option = (valeur, texte) => {
    const o = element('option', '', texte);
    o.value = valeur;
    choix.append(o);
  };
  option('', 'Aucune playlist');
  playlists.forEach((p) => option(p.nom, p.nom));
  option('+', '＋ Nouvelle playlist…');
  choix.value = [...choix.options].some((o) => o.value === actuel) ? actuel : '';
  $('destination-nom').hidden = choix.value !== '+';
}

async function envoyerDemande() {
  const dire = (texte) => { $('message').textContent = texte; };
  if (!localStorage.getItem(CLE_GITHUB)) return dire('Colle d\'abord ta clé, plus bas.');
  const lien = lienYouTube($('lien').value);
  if (!lien) return dire('Colle un lien YouTube.');
  const destination = $('destination').value;
  const playlist = destination === '+' ? $('destination-nom').value.trim() : destination;
  if (destination === '+' && !playlist) return dire('Donne un nom à la nouvelle playlist.');
  $('envoyer').disabled = true;
  try {
    await demander(adresse('demandes', `${Date.now()}.json`), undefined, {
      method: 'PUT',
      body: JSON.stringify({ message: 'demande', content: enBase64(JSON.stringify({ lien, playlist })) })
    });
    $('lien').value = '';
    noter(`demande envoyée : ${lien}`);
    await recevoir({ discret: true });
    dire('Demande envoyée. La musique arrivera quand ton PC sera allumé, souvent en une ou deux minutes.');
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

$('ajout').ontoggle = () => { if ($('ajout').open) afficherDestinations(); };
$('destination').onchange = () => { $('destination-nom').hidden = $('destination').value !== '+'; };
$('envoyer').onclick = envoyerDemande;
$('recevoir').onclick = async () => {
  const saisie = $('cle').value.trim();
  if (saisie) {
    localStorage.setItem(CLE_GITHUB, saisie);
    $('cle').value = '';
    $('cle').placeholder = 'Clé enregistrée';
  }
  if (!localStorage.getItem(CLE_GITHUB)) $('message').textContent = 'Colle d\'abord ta clé.';
  else await recevoir();
};
$('oublier').onclick = () => {
  localStorage.removeItem(CLE_GITHUB);
  $('cle').value = '';
  $('cle').placeholder = 'github_pat_…';
  $('message').textContent = 'Clé effacée de ce téléphone.';
};
document.addEventListener('visibilitychange', verifierArrivees);
