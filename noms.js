'use strict';

// Titres et artistes propres, à partir des noms YouTube, et sons déjà présents dans l'appli.

/* ---------- Du nom YouTube au titre et aux artistes ---------- */

// yt-dlp remplace les signes interdits dans un nom de fichier par des sosies : on remet les vrais.
const SOSIES = { '⧸': '/', '⧹': '\\', '：': ':', '？': '?', '｜': '|', '＊': '*', '＂': '"', '＜': '<', '＞': '>' };
const EN_TROP = 'clip|officiel|official|audio|vid[eé]o|lyrics?|paroles|visuali[sz]er|prod|free|download|out now|release|hd|hq|4k|explicit|tiktok';
const VERSION = /\b(remix|mix|edit|version|bootleg|cover|live|acoustic|sped up|slowed)\b/i;
const MOTS_EN_TROP = new RegExp(`\\b(?:${EN_TROP})\\b`, 'i');
const cleArtiste = (nom) => sansAccents(nom).replace(/[^\p{L}\p{N}$]+/gu, '');

function separerArtistes(texte) {
  return texte.split(/\s*,\s*|\s+(?:&|x|\/|vs\.?|feat\.?|ft\.?)\s+/i).map((a) => a.trim()).filter(Boolean);
}

// Enlève « (Clip officiel) », « [FREE DOWNLOAD] », « // Album gratuit // 2019 »…
function sansRajouts(texte) {
  // « Titre // Clip officiel // 2019 » : on ne garde que ce qui n'est pas un rajout.
  const parts = texte.split(/\s*(?:\/\/|\|)\s*/).filter(Boolean);
  if (parts.length > 1) {
    texte = parts[0].includes(' - ') ? parts[0]
      : [parts[0], ...parts.slice(1).filter((p) => !MOTS_EN_TROP.test(p) && !/\b(album|vol|\d{4})\b/i.test(p))].join(' - ');
  }
  texte = texte.replace(/\s*[([]([^)\]]*)(?:[)\]]|$)/g, (tout, dedans) => {
    if (!MOTS_EN_TROP.test(dedans)) return tout;
    if (!VERSION.test(dedans)) return '';
    const reste = dedans.replace(new RegExp(MOTS_EN_TROP, 'gi'), ' ').replace(/\s+/g, ' ').trim();
    return ` (${reste})`;
  });
  return texte
    .replace(/([)\]])\.\s+\S.*$/, '$1')              // « (Remix). AMAZING SUMMER VIBE »
    .replace(/\s+(?:\/(?=[^\s/])|※).*$/, '')          // « Titre /Brazilian Phonk ※ … »
    .replace(/\s+(?:clip officiel|audio officiel|official(?: music)?(?: video| audio| visualizer)?|officiel|offic\w*|AUDIO|tiktok song)$/i,
      (fin) => (/^\s+audio$/i.test(fin) && !/AUDIO/.test(fin) ? fin : ''))
    .replace(/(?:\s|\p{Extended_Pictographic}|\p{Regional_Indicator}|\uFE0F|\u200D)+$/u, '');
}

// « TRUST NOBODY » devient « Trust Nobody ». Les titres courts (« DIE », « PSO BOP ») restent en capitales.
function sansCrier(titre) {
  const dehors = titre.replace(/[([][^)\]]*[)\]]/g, ' ');
  const mots = dehors.split(/\s+/).filter((m) => /\p{L}/u.test(m));
  const lettres = titre.replace(/\P{L}/gu, '');
  const crie = mots.length > 1 && lettres.length >= 10 && titre === titre.toUpperCase();
  const zigzag = mots.length > 2 && mots.filter((m) => /\p{Lu}\p{Ll}*\p{Lu}/u.test(m) && /\p{Ll}/u.test(m)).length > mots.length / 2;
  if (!crie && !zigzag) return titre;
  return titre.replace(/[\p{L}\p{M}'’]+/gu, (mot) => {
    if (mot.length <= 4 && !/[AEIOUYÀÂÉÈÊÎÔÛ]/i.test(mot)) return mot;   // DJ, LCD, TH…
    return mot[0].toUpperCase() + mot.slice(1).toLowerCase();
  });
}

// « Titre - Artiste » au lieu de « Artiste - Titre ».
function estALEnvers(gauche, droite, artisteFichier, connus) {
  if ((droite.match(/ \/ /g) || []).length > 1) return true;
  if (VERSION.test(gauche.match(/[([].*/)?.[0] || '') && !VERSION.test(droite)) return true;
  const fichier = cleArtiste(artisteFichier);
  if (fichier.length > 2 && cleArtiste(droite).includes(fichier) && !cleArtiste(gauche).includes(fichier)) return true;
  const premier = (texte) => cleArtiste(separerArtistes(texte)[0] || '');
  // La chaîne « Macklemore Music » porte le nom de l'artiste.
  if (premier(droite).length > 3 && fichier.startsWith(premier(droite)) && !fichier.startsWith(premier(gauche))) return true;
  const compte = (texte) => connus.get(premier(texte))?.n || 0;
  return compte(droite) > 0 && compte(gauche) < 2;
}

function nomsPropres(nom, artisteFichier = '', connus = new Map()) {
  let texte = nom.replace(/[⧸⧹：？｜＊＂＜＞]/g, (c) => SOSIES[c]).replace(/\s+/g, ' ').trim();
  const invites = [];
  const inviter = (liste, complet) => {
    const noms = separerArtistes(liste);
    invites.push(...(complet ? noms : noms.slice(0, -1)));   // nom coupé : le dernier est incomplet
    return '';
  };
  texte = sansRajouts(texte)
    .replace(/\s*[([]\s*(?:feat|ft|featuring|with|avec)\b\.?\s*([^)\]]*)([)\]]|$)/gi, (_, liste, fin) => inviter(liste, fin))
    .replace(/\s+(?:feat|ft|featuring)\b\.?\s+(.+?)(?=\s*[([]|\s+-\s|$)/i, (_, liste) => inviter(liste, true));
  texte = sansRajouts(texte);

  const parts = texte.split(/\s+[-–—]\s+/).filter(Boolean);
  let artistes = parts.length > 1 ? parts.shift() : '';
  let titre = parts.join(' - ');
  if (artistes && estALEnvers(artistes, titre, artisteFichier, connus)) {
    const vrais = parts.pop();
    titre = [artistes, ...parts].join(' - ');
    artistes = vrais;
  }
  // « Naps Chicha kaloud », sans tiret : l'artiste n'a pas à être répété dans le titre.
  if (!artistes && artisteFichier && sansAccents(titre).startsWith(`${sansAccents(artisteFichier)} `)) titre = titre.slice(artisteFichier.length);
  const noms = [...separerArtistes(artistes || artisteFichier), ...invites];
  const uniques = new Map();
  for (const n of noms) {
    // « @ZiakCC » est un nom de chaîne : on y reconnaît « Ziak ».
    const cle = cleArtiste(n);
    const chaine = n.startsWith('@') && !connus.get(cle)?.ecrit.match(/^[^@]/)
      && [...connus.keys()].find((k) => k.length > 3 && k !== cle && cle.startsWith(k));
    const ecrit = (connus.get(chaine || cle)?.ecrit || n).replace(/^@/, '');   // la même orthographe partout
    if (!uniques.has(cleArtiste(ecrit))) uniques.set(cleArtiste(ecrit), ecrit);
  }
  return { titre: sansCrier(titre.trim()) || nom, artistes: [...uniques.values()].join(', ') };
}

// Les artistes de l'appli : combien de fois, et l'écriture la plus courante (« Gazo » plutôt que « GAZO »).
function artistesConnus(liste) {
  const connus = new Map();
  for (const piste of liste) {
    const texte = piste.infos.artistes ?? (artistesDuNom(piste.original) || piste.etiquettes.artiste || '');
    for (const nom of separerArtistes(texte)) {
      const cle = cleArtiste(nom);
      if (!cle) continue;
      if (!connus.has(cle)) connus.set(cle, { n: 0, formes: new Map() });
      const a = connus.get(cle);
      a.n++;
      a.formes.set(nom, (a.formes.get(nom) || 0) + 1);
    }
  }
  const crie = (nom) => nom === nom.toUpperCase();
  for (const a of connus.values()) {
    a.ecrit = [...a.formes].sort(([x, n], [y, m]) => crie(x) - crie(y) || m - n)[0][0];
  }
  return connus;
}

const nomsPropresDe = (piste, connus) => nomsPropres(piste.original, piste.etiquettes.artiste, connus);

/* ---------- « Nettoyer les titres » ---------- */

// Ce que tu as modifié toi-même n'est jamais proposé.
function titresANettoyer() {
  const connus = artistesConnus(pistes);
  return pistes.filter((p) => p.infos.titre === undefined && p.infos.artistes === undefined)
    .map((piste) => ({ piste, ...nomsPropresDe(piste, connus) }))
    .filter((r) => r.titre !== r.piste.nom || r.artistes !== r.piste.artistes);
}

function ouvrirNettoyage() {
  const propositions = titresANettoyer();
  const refuses = new Set();
  const compter = () => {
    const n = propositions.length - refuses.size;
    $('titres-garder').textContent = n ? `Nettoyer ${pluriel(n, 'titre')}` : 'Rien de coché';
    $('titres-garder').disabled = !n;
  };
  $('titres-aide').textContent = propositions.length
    ? 'Décoche ceux que tu préfères garder comme avant. Les fichiers ne sont pas modifiés.'
    : 'Tous tes titres sont déjà propres.';
  $('titres-liste').replaceChildren(...propositions.map((r) => {
    const texte = textes(r.titre, r.artistes || 'Artiste inconnu');
    texte.append(element('span', 'avant', `Avant : ${[r.piste.artistes, r.piste.nom].filter(Boolean).join(' · ')}`));
    return ligneACocher(image(imageDe(r.piste)), texte, true, (oui) => {
      if (oui) refuses.delete(r);
      else refuses.add(r);
      compter();
    });
  }));
  $('titres-garder').hidden = !propositions.length;
  compter();
  $('titres-garder').onclick = async () => {
    const choisis = propositions.filter((r) => !refuses.has(r) && trouver(r.piste.id));
    $('titres').close();
    for (const { piste, titre, artistes } of choisis) await changerInfos(piste, { titre, artistes });
    dessiner();
    majCourant();
    confirme(`${pluriel(choisis.length, 'titre')} ${choisis.length > 1 ? 'nettoyés' : 'nettoyé'}`);
  };
  $('titres').showModal();
  $('titres').scrollTop = 0;
}
$('titres-ouvrir').onclick = ouvrirNettoyage;

// Une musique qui vient d'arriver est nettoyée toute seule, une fois ses étiquettes lues.
async function nettoyerArrivee(piste) {
  if (!trouver(piste.id) || piste.infos.titre !== undefined) return;
  const { titre, artistes } = nomsPropresDe(piste, artistesConnus(pistes));
  if (titre === piste.nom && artistes === piste.artistes) return;
  await changerInfos(piste, { titre, artistes });
  majLigne(piste);
  if (piste.id === courantId) majCourant();
}

/* ---------- « Tu l'as déjà » ---------- */

// L'identifiant de la vidéo (11 signes), ou rien pour une playlist.
const videoDe = (lien) => lien.match(/(?:youtu\.be\/|[?&]v=|\/(?:shorts|live|embed)\/)([\w-]{11})(?![\w-])/)?.[1] || '';

const titresYouTube = new Map();   // identifiant → { titre, chaine }, demandé à YouTube dès qu'un lien est collé

async function lireTitreYouTube(video) {
  if (!video || titresYouTube.has(video)) return;
  try {
    const adresse = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://youtu.be/${video}`)}`;
    const r = await fetch(adresse, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return;
    const { title, author_name: chaine } = await r.json();
    titresYouTube.set(video, { titre: title, chaine: (chaine || '').replace(/\s*-\s*Topic$/i, '') });
  } catch { /* pas de réponse : l'ajout reste possible, sans cette vérification */ }
}

// Renvoie { piste, exact } si le son est déjà dans l'appli. « exact » : c'est la même vidéo.
function dejaLa(lien) {
  const video = videoDe(lien);
  if (!video) return null;
  const meme = pistes.find((p) => p.infos.lien === video);
  if (meme) return { piste: meme, exact: true };
  const infos = titresYouTube.get(video);
  if (!infos) return null;
  const connus = artistesConnus(pistes);
  const { titre, artistes } = nomsPropres(infos.titre, infos.chaine, connus);
  const cles = (texte) => separerArtistes(texte).map(cleArtiste).filter(Boolean);
  const voulus = cles(artistes);
  const simple = titreSimple({ nom: titre });
  const piste = pistes.find((p) => {
    const propre = p.infos.titre === undefined ? nomsPropresDe(p, connus) : { titre: p.nom, artistes: p.artistes };
    if (titreSimple({ nom: propre.titre }) !== simple) return false;
    const siens = cles(propre.artistes);
    return !siens.length || !voulus.length || siens.some((a) => voulus.includes(a));
  });
  return piste ? { piste, exact: false } : null;
}

let examen = Promise.resolve();
function examinerLiens() {
  const liens = liensYouTube($('lien').value);
  examen = Promise.all(liens.map((l) => lireTitreYouTube(videoDe(l)))).then(() => {
    // Le champ a pu changer pendant la réponse.
    if (liensYouTube($('lien').value).join() !== liens.join()) return;
    const connus = liens.map(dejaLa).filter(Boolean);
    const aide = $('lien-aide');
    const seul = liens.length === 1 && titresYouTube.get(videoDe(liens[0]));
    aide.textContent = connus.length > 1 ? `Tu as déjà ${connus.length} de ces sons.`
      : connus.length ? `Tu as déjà « ${connus[0].piste.nom} ».` : seul ? seul.titre : '';
    aide.classList.toggle('attention', connus.length > 0);
    aide.hidden = !aide.textContent;
  });
  return examen;
}
$('lien').addEventListener('input', examinerLiens);

// Demande quoi faire des sons déjà là ; renvoie les liens à ajouter, ou null si on annule.
async function ecarterDejaLa(liens, connus) {
  const n = connus.length;
  const autres = liens.filter((l) => !connus.some((c) => c.lien === l));
  const choix = [];
  if (destination) choix.push({ valeur: 'ranger', texte: `Ranger ${n > 1 ? 'ceux que j’ai' : 'celui que j’ai'} dans « ${destination} »`, ic: 'playlists' });
  if (autres.length) choix.push({ valeur: 'autres', texte: autres.length > 1 ? `Ajouter seulement les ${autres.length} autres` : 'Ajouter seulement l’autre', ic: 'coche' });
  // La même vidéo une deuxième fois ne sert à rien ; une autre version, peut-être.
  if (connus.some((c) => !c.exact)) choix.push({ valeur: 'tout', texte: 'Ajouter quand même', ic: 'plus' });
  if (!choix.length) {
    dire(n > 1 ? `Tu as déjà ces ${n} sons.` : `Tu l’as déjà : « ${connus[0].piste.nom} »`);
    return null;
  }
  const action = await proposer(n > 1 ? `Tu as déjà ${n} de ces sons` : `Tu as déjà « ${connus[0].piste.nom} »`, choix);
  if (!action) return null;
  if (action === 'tout') return liens.filter((l) => !connus.some((c) => c.lien === l && c.exact));
  if (action === 'ranger') {
    for (const { piste } of connus) await ajouterALaPlaylist(destination, piste.id);
    confirme(n > 1 ? `${n} sons dans « ${destination} »` : `Rangé dans « ${destination} »`);
  }
  return autres;
}
