"""Programme iPhone de « Ma Musique », à lancer dans a-Shell (ou a-Shell mini).

    python ma_musique.py cle               enregistre la clé GitHub sur ce téléphone
    python ma_musique.py LIEN [PLAYLIST]   télécharge une musique et l'envoie dans l'appli
    python ma_musique.py partage LIEN      pareil, en demandant d'abord la playlist (raccourci iPhone)
    python ma_musique.py maj               met à jour ce programme et yt-dlp

Il fait le travail du PC : télécharger (yt-dlp), mettre au même volume (ffmpeg), déposer dans
« musiques/ » du dépôt privé. L'appli récupère ensuite la musique et l'efface du dépôt.
La clé reste dans un fichier de ce téléphone ; elle n'est jamais écrite ici ni affichée.
"""
import base64
import json
import os
import re
import runpy
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import parse_qs, urlparse

GITHUB = os.environ.get('MM_GITHUB', 'https://api.github.com')
FICHIER_CLE = Path(os.environ.get('MM_CLE', Path.home() / 'Library' / 'ma-musique-cle.txt'))
FICHIER_COMPTE = FICHIER_CLE.with_name('ma-musique-compte.txt')   # nom GitHub de la personne
SITES = {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'}
TAILLE_MAX = 95 * 1024 * 1024   # GitHub refuse les fichiers de plus de 100 Mo
ESSAIS = 8
ATTENTE = 60   # secondes sans aucun progrès avant de dire que ffmpeg est bloqué


class Souci(Exception):
    """Problème à expliquer simplement, sans détail technique."""


def dire(texte):
    print(texte, flush=True)


def ouvrir(requete, delai=120):
    try:
        import certifi
        contexte = ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        contexte = ssl.create_default_context()
    return urllib.request.urlopen(requete, timeout=delai, context=contexte)


# ---------- GitHub ----------

def compte(cle=None):
    """Le nom GitHub à qui appartient la clé : il donne le dépôt privé et l'adresse de l'appli."""
    if not FICHIER_COMPTE.exists():
        try:
            nom = appeler('/user', cle=cle)['login']
        except urllib.error.HTTPError as erreur:
            if erreur.code not in (403, 404):
                raise
            dire('Ton nom GitHub :')
            nom = input().strip()
        if not re.fullmatch(r'[\w-]+', nom):
            raise Souci('Ce nom GitHub n’est pas valable.')
        FICHIER_COMPTE.parent.mkdir(parents=True, exist_ok=True)
        FICHIER_COMPTE.write_text(nom, 'utf-8')
    return FICHIER_COMPTE.read_text('utf-8').strip()


def github(chemin, donnees=None, methode=None, cle=None):
    """Une demande sur le dépôt privé de la personne."""
    return appeler(f'/repos/{compte(cle)}/ma-musique-prive{chemin}', donnees, methode, cle)


def appeler(chemin, donnees=None, methode=None, cle=None):
    cle = cle or (FICHIER_CLE.read_text('utf-8').strip() if FICHIER_CLE.exists() else '')
    if not cle:
        raise Souci('Il manque la clé GitHub. Lance d’abord :\npython ~/Documents/ma_musique.py cle')
    requete = urllib.request.Request(
        f'{GITHUB}{chemin}', method=methode or ('POST' if donnees is not None else 'GET'),
        data=None if donnees is None else json.dumps(donnees).encode(),
        headers={'Authorization': f'Bearer {cle}', 'Accept': 'application/vnd.github+json',
                 'Content-Type': 'application/json', 'User-Agent': 'ma-musique'})
    with ouvrir(requete) as reponse:
        return json.loads(reponse.read() or b'null')


def deposer_blob(octets, cle=None):
    contenu = base64.b64encode(octets).decode()
    return github('/git/blobs', {'content': contenu, 'encoding': 'base64'}, cle=cle)['sha']


def envoyer(nom, octets, playlist, video):
    """Ajoute la musique (avec sa playlist et l'identifiant de la vidéo) en une seule fois, et vide l'historique quand c'est possible."""
    audio = deposer_blob(octets)
    annexe = deposer_blob(json.dumps({'playlist': playlist, 'lien': video}, ensure_ascii=False).encode())
    for _ in range(5):
        tete = github('/git/ref/heads/main')['object']['sha']
        arbre = github(f'/git/commits/{tete}')['tree']['sha']
        presents = {f['path'] for f in github(f'/git/trees/{arbre}?recursive=1')['tree']}
        libre, n = nom, 2
        while f'musiques/{libre}.m4a' in presents:
            libre, n = f'{nom} ({n})', n + 1
        ajouts = [{'path': f'musiques/{libre}.m4a{fin}', 'mode': '100644', 'type': 'blob', 'sha': sha}
                  for fin, sha in (('', audio), ('.json', annexe))]
        neuf = github('/git/trees', {'base_tree': arbre, 'tree': ajouts})['sha']
        # Un commit sans parent oublie les musiques déjà reçues. On s'en abstient si le PC a du
        # travail en cours, ou si quelqu'un a écrit entre-temps.
        vider = not any(p.startswith('demandes/') for p in presents)
        commit = github('/git/commits', {'message': 'Musique prête', 'tree': neuf, 'parents': [] if vider else [tete]})['sha']
        if github('/git/ref/heads/main')['object']['sha'] != tete:
            continue
        try:
            github('/git/refs/heads/main', {'sha': commit, 'force': vider}, 'PATCH')
            return libre
        except urllib.error.HTTPError as erreur:
            if erreur.code not in (409, 422):
                raise
            time.sleep(1)
    raise Souci('Le dépôt GitHub est occupé. Réessaie dans une minute.')


def enregistrer_cle():
    dire('Colle ta clé GitHub, puis appuie sur Entrée :')
    cle = input().strip()
    if not cle:
        raise Souci('Rien n’a été collé.')
    FICHIER_COMPTE.unlink(missing_ok=True)   # la nouvelle clé est peut-être celle d'un autre compte
    try:
        if github('', cle=cle).get('private') is False:
            raise Souci('Ton dépôt ma-musique-prive est public. Rends-le privé sur GitHub, puis recommence.')
        try:
            deposer_blob(b'essai', cle)   # vérifie le droit d'écrire, sans rien changer au dépôt
        except urllib.error.HTTPError as erreur:
            if erreur.code != 409:
                raise
            # Dépôt tout neuf : il lui faut un premier fichier.
            github('/contents/README.md', {'message': 'Début', 'content': base64.b64encode(b'# Ma Musique\n').decode()}, 'PUT', cle)
    except urllib.error.HTTPError as erreur:
        if erreur.code in (401, 403, 404):
            FICHIER_COMPTE.unlink(missing_ok=True)
            raise Souci('Clé refusée. Vérifie que ton dépôt ma-musique-prive existe, que la clé y donne accès, '
                        'et qu’elle a le droit « Contents : Read and write ».')
        raise
    FICHIER_CLE.parent.mkdir(parents=True, exist_ok=True)
    FICHIER_CLE.write_text(cle, 'utf-8')
    FICHIER_CLE.chmod(0o600)
    dire('Clé enregistrée. Elle reste sur ce téléphone.')


# ---------- YouTube ----------

def propre(titre):
    """« GAZO - DIE (Clip officiel) » devient « GAZO - DIE » (comme sur le PC)."""
    mots = r'clip|officiel|official|audio|vid[eé]o|lyrics?|paroles|visualizer'
    titre = re.sub(rf'\s*[\(\[][^\)\]]*\b(?:{mots})\b[^\)\]]*[\)\]]', '', titre, flags=re.I)
    titre = re.sub(r'[<>:"/\\|?*\x00-\x1f]', ' ', titre)
    titre = re.sub(r'\.(wmv|mp4|mp3|mkv|avi|mov|webm|m4a)$', '', titre.strip(), flags=re.I)
    return re.sub(r'\s+', ' ', titre).strip(' .-_')[:100].strip(' .') or 'Sans titre'


class Silence:
    def debug(self, _): pass
    info = warning = error = debug


def youtube(lien, telecharger=True, **options):
    from yt_dlp import YoutubeDL
    with YoutubeDL({'quiet': True, 'no_warnings': True, 'noprogress': True, 'logger': Silence(),
                    'fixup': 'never', 'noplaylist': True, 'cachedir': False, **options}) as outil:
        return outil.extract_info(lien, download=telecharger)


def videos(liens):
    """Les vidéos à télécharger, chacune une fois, pour un ou plusieurs liens séparés par des espaces."""
    trouvees = [video for lien in liens.split() for video in videos_du_lien(lien)]
    if not trouvees:
        raise Souci('Ce n’est pas un lien YouTube.')
    return list(dict.fromkeys(trouvees))


def videos_du_lien(lien):
    """Une vidéo, ou celles d'une playlist (50 au plus)."""
    adresse = urlparse(lien)
    if adresse.scheme != 'https' or (adresse.hostname or '') not in SITES:
        raise Souci('Ce n’est pas un lien YouTube.')
    if adresse.path != '/playlist' or not parse_qs(adresse.query).get('list'):
        return [lien]
    liste = youtube(lien, False, extract_flat=True, noplaylist=False, playlistend=50)
    return [f'https://youtu.be/{v["id"]}' for v in liste.get('entries') or [] if v]


def telecharger(lien, dossier):
    from yt_dlp.utils import DownloadError
    for essai in range(1, ESSAIS + 1):
        try:
            # « visionos » : le seul accès qui donne le son sans moteur JavaScript.
            return youtube(lien, format='bestaudio[ext=m4a]', outtmpl=str(dossier / 'source.m4a'), overwrites=True,
                           extractor_args={'youtube': {'player_client': ['visionos']}})
        except DownloadError as erreur:
            texte = re.sub(r'\x1b\[[0-9;]*m', '', str(erreur))
            if 'confirm your age' in texte:
                raise Souci('YouTube demande l’âge pour cette vidéo. Essaie une autre vidéo du même son.')
            if not re.search(r'403|timed out|timeout|reset|Temporary|Incomplete|resolve|Remote end', texte, re.I):
                raise Souci('YouTube refuse cette vidéo : ' + re.sub(r'^ERROR: (\[[^\]]+\] [\w-]+: )?', '', texte)[:200])
        if essai < ESSAIS:
            dire(f'YouTube a refusé, nouvel essai ({essai + 1} sur {ESSAIS})…')
            time.sleep(2)
    raise Souci('YouTube refuse pour le moment. Réessaie plus tard, ou lance la mise à jour :\npython ~/Documents/ma_musique.py maj')


def pochette(info, dossier):
    for taille in ('maxresdefault', 'sddefault', 'hqdefault'):
        try:
            with ouvrir(f'https://i.ytimg.com/vi/{info["id"]}/{taille}.jpg', 20) as reponse:
                octets = reponse.read()
            if octets[:2] == b'\xff\xd8':
                (dossier / 'pochette.jpg').write_bytes(octets)
                return dossier / 'pochette.jpg'
        except OSError:
            pass
    return None


def lisible(fichier):
    """Vrai si le fichier est d'un seul tenant : en morceaux (« moof »), l'iPhone double sa durée."""
    if not fichier.exists():
        return False
    blocs, octets, debut = set(), fichier.read_bytes(), 0
    while debut + 8 <= len(octets):
        taille = int.from_bytes(octets[debut:debut + 4], 'big')
        if taille == 1:
            taille = int.from_bytes(octets[debut + 8:debut + 16], 'big')
        blocs.add(octets[debut + 4:debut + 8])
        if taille < 8:
            break
        debut += taille
    return {b'moov', b'mdat'} <= blocs and b'moof' not in blocs


def lancer_ffmpeg(arguments, cible, duree, dossier):
    """Lance ffmpeg ; renvoie '' si le fichier est prêt, sinon l'erreur.

    Dans a-Shell, Python ne referme pas les canaux (« PIPE ») d'une commande : les lire bloque pour
    toujours. Tout passe donc par des fichiers, et c'est l'avancement écrit par ffmpeg qui fait foi."""
    suivi, journal = dossier / 'avance.txt', dossier / 'erreurs.txt'
    suivi.unlink(missing_ok=True)
    sortie = os.open(journal, os.O_WRONLY | os.O_CREAT | os.O_TRUNC)
    try:
        commande = subprocess.Popen(
            ['ffmpeg', '-nostdin', '-v', 'error', '-nostats', '-progress', str(suivi), '-y', *arguments, str(cible)],
            stdin=subprocess.DEVNULL, stdout=sortie, stderr=sortie)
    finally:
        if os.name == 'nt':   # dans a-Shell, ffmpeg se sert de ce même numéro de fichier et le ferme lui-même
            os.close(sortie)
    etat, change, affiche = None, time.time(), 0
    while True:
        time.sleep(0.3)
        code = commande.poll()
        texte = suivi.read_text('utf-8', 'replace') if suivi.exists() else ''
        nouveau = (len(texte), cible.stat().st_size if cible.exists() else 0)
        if nouveau != etat:
            etat, change = nouveau, time.time()
        calme = time.time() - change
        temps = re.findall(r'out_time_us=(\d+)', texte)
        part = min(99, int(int(temps[-1]) / 10000 / duree)) if temps and duree else 0
        if part >= affiche + 20:
            affiche = part - part % 20
            dire(f'  {affiche} %')
        if (code == 0 or calme > 2) and 'progress=end' in texte and lisible(cible):
            return ''
        if code or (code == 0 and calme > 5):
            return journal.read_text('utf-8', 'replace').strip()[-300:] or f'ffmpeg s’est arrêté (code {code})'
        if calme > ATTENTE:
            # Encore en route quelque part : en lancer un second dans la même appli serait risqué.
            raise Souci(f'ffmpeg est bloqué à {part} %. Ferme complètement a-Shell, puis réessaie. '
                        + journal.read_text('utf-8', 'replace').strip()[-300:])


def preparer(info, titre, dossier):
    """Répare la durée, met au même volume que les autres et ajoute artiste, album et pochette."""
    source, cible, image = dossier / 'source.m4a', dossier / 'pret.m4a', pochette(info, dossier)
    artistes = info.get('artists') or [info.get('artist') or info.get('uploader') or '']
    # Dans un fichier : aucun titre bizarre ne peut gêner la commande.
    protege = lambda texte: re.sub(r'([=;#\\])', r'\\\1', ' '.join(texte.split()))
    textes = dossier / 'textes.txt'
    textes.write_text(f';FFMETADATA1\ntitle={protege(titre)}\nartist={protege(", ".join(a for a in artistes if a))}\n'
                      f'album={protege(info.get("album") or "")}\n', 'utf-8')
    volume = ['-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '160k', '-ar', '44100']
    avec_image = ['-i', str(image)], ['-map', '2:v:0', '-c:v', 'copy', '-disposition:v', 'attached_pic']
    # Du mieux au minimum : si ffmpeg ne sait pas tout faire ici, on garde au moins la bonne durée.
    recettes = [(volume, True, ''), (volume, False, 'sans pochette'),
                (['-c:a', 'copy'], True, 'volume non réglé'), (['-c:a', 'copy'], False, 'volume non réglé, sans pochette')]
    erreur = ''
    for son, veut_image, manque in recettes:
        if veut_image and not image:
            continue
        entree, sortie = avec_image if veut_image else ([], [])
        cible.unlink(missing_ok=True)
        try:
            erreur = lancer_ffmpeg(
                ['-i', str(source), '-f', 'ffmetadata', '-i', str(textes), *entree, '-map', '0:a:0', *sortie,
                 '-map_metadata', '1', *son, '-movflags', '+faststart'],
                cible, info.get('duration') or 0, dossier)
        except OSError as souci:
            erreur = str(souci)
            break
        if not erreur:
            if manque:
                dire(f'({manque})')
            return cible
    raise Souci(f'La musique n’a pas pu être préparée : {erreur or "ffmpeg ne répond pas"}')


def ajouter(lien, playlist):
    debut = time.time()
    with tempfile.TemporaryDirectory() as dossier:
        dossier = Path(dossier)
        dire('Téléchargement…')
        info = telecharger(lien, dossier)
        titre = propre(info.get('title') or '')
        dire(f'{titre}\nPréparation du son… (garde a-Shell à l’écran)')
        octets = preparer(info, titre, dossier).read_bytes()
    if len(octets) > TAILLE_MAX:
        raise Souci('Cette vidéo est trop longue.')
    dire('Envoi vers l’appli…')
    envoyer(titre, octets, playlist, info['id'])
    dire(f'Prêt en {time.time() - debut:.0f} secondes.')


# ---------- Partager depuis YouTube ----------

def derniere_sauvegarde():
    """Ce que l'appli a sauvegardé en dernier (playlists, musiques) ; vide s'il n'y a rien à lire."""
    try:
        noms = [f['name'] for f in github('/contents/sauvegarde')]
        jours = sorted(n for n in noms if re.fullmatch(r'\d{4}-\d\d-\d\d\.json', n))
        return json.loads(base64.b64decode(github(f'/contents/sauvegarde/{jours[-1]}')['content'])) if jours else {}
    except urllib.error.HTTPError as erreur:
        if erreur.code == 404:   # pas encore de sauvegarde
            return {}
        raise
    except ValueError:
        return {}


def deja_la(lien, sauvegarde):
    """Le nom de la musique si cette vidéo est déjà dans l'appli."""
    video = re.search(r'(?:youtu\.be/|[?&]v=|/(?:shorts|live|embed)/)([\w-]{11})(?![\w-])', lien)
    for morceau in sauvegarde.get('morceaux', []) if video else []:
        if morceau.get('lien') == video[1]:
            return morceau.get('titre') or morceau['fichier'].rsplit('|', 1)[0]
    return ''


def choisir_playlist(sauvegarde):
    noms = [p['nom'] for p in sauvegarde.get('playlists', [])]
    dire('\nDans quelle playlist ?')
    for n, nom in enumerate(noms, 1):
        dire(f'  {n}  {nom}')
    dire('Tape son numéro, ou un nouveau nom. Entrée : aucune.')
    reponse = input('> ').strip()
    if reponse.isdigit() and 1 <= int(reponse) <= len(noms):
        return noms[int(reponse) - 1]
    if reponse.isdigit():
        raise Souci('Il n’y a pas de playlist avec ce numéro. Partage à nouveau la vidéo.')
    return reponse[:60]


def partager(texte):
    """Le raccourci iPhone envoie le lien partagé par YouTube, parfois avec le titre devant."""
    lien = re.search(r'https://\S+', texte)
    if not lien:
        raise Souci('Le raccourci n’a pas envoyé de lien. Vérifie « Entrée du raccourci » à la fin de l’URL.')
    sauvegarde = derniere_sauvegarde()
    deja = deja_la(lien[0], sauvegarde)
    if deja:
        dire(f'\nTu l’as déjà : {deja}')
        return None
    return lien[0], choisir_playlist(sauvegarde)


# ---------- Départ ----------

def mettre_a_jour():
    site = os.environ.get('MM_SITE', f'https://{compte().lower()}.github.io/ma-musique')
    with ouvrir(f'{site}/telephone/ma_musique.py') as reponse:
        texte = reponse.read()
    compile(texte, 'ma_musique.py', 'exec')   # n'enregistre pas un fichier abîmé
    Path(__file__).write_bytes(texte)
    dire('Programme à jour. Mise à jour de yt-dlp…')
    sys.argv = ['pip', 'install', '--user', '--upgrade', '--disable-pip-version-check', 'yt-dlp']
    runpy.run_module('pip', run_name='__main__')


def lire_arguments(arguments):
    """« LIEN PLAYLIST », ou un seul mot codé envoyé par l'appli (sans espace ni guillemet)."""
    if len(arguments) == 1 and not arguments[0].startswith('http'):
        try:
            code = arguments[0]
            demande = json.loads(base64.urlsafe_b64decode(code + '=' * (-len(code) % 4)))
            return str(demande['lien']).strip(), str(demande.get('playlist') or '')[:60]
        except (ValueError, KeyError, TypeError):
            raise Souci('Ce n’est pas un lien YouTube.')
    return arguments[0].strip(), ' '.join(arguments[1:])[:60]


def principal(arguments):
    if not arguments:
        return dire(__doc__)
    if arguments[0] == 'cle':
        return enregistrer_cle()
    if arguments[0] == 'maj':
        return mettre_a_jour()
    partage = arguments[0] == 'partage'
    if not partage:
        lien, playlist = lire_arguments(arguments)
    github('')   # clé absente ou refusée : inutile de télécharger pour rien
    if partage:
        choix = partager(' '.join(arguments[1:]))
        if not choix:
            return
        lien, playlist = choix
    liste, ratees = videos(lien), 0
    for n, video in enumerate(liste, 1):
        if len(liste) > 1:
            dire(f'\n— {n} sur {len(liste)} —')
        try:
            ajouter(video, playlist)
        except Souci as souci:
            if len(liste) == 1:
                raise
            ratees += 1
            dire(f'Raté : {souci}')
    if ratees:
        dire(f'\n{ratees} musique(s) ratée(s).')
    if ratees < len(liste):
        dire('\nC’EST BON ! Retourne dans Ma Musique : le son arrive.')


if __name__ == '__main__':
    try:
        principal(sys.argv[1:])
    except Souci as souci:
        dire(f'\nRATÉ. {souci}')
        sys.exit(1)
    except urllib.error.HTTPError as erreur:
        dire('\nRATÉ. ' + ('La clé GitHub est refusée ou expirée. Remets-la avec :\npython ~/Documents/ma_musique.py cle'
                          if erreur.code in (401, 403, 404) else f'GitHub ne répond pas bien (erreur {erreur.code}). Réessaie.'))
        sys.exit(1)
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        dire('\nRATÉ. Pas d’internet ?')
        sys.exit(1)
