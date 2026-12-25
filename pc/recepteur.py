"""Programme PC de « Ma Musique ».

Toutes les minutes : lit les demandes déposées par le téléphone dans le dépôt GitHub privé,
télécharge les musiques (yt-dlp), les met au même volume (ffmpeg), les dépose dans « musiques/ »,
puis efface de l'historique ce que le téléphone a déjà reçu.

Aucune clé ici : git utilise la connexion GitHub déjà enregistrée sur le PC.
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

DOSSIER = Path(os.environ.get('MM_DOSSIER', Path.home() / '.ma-musique-pc'))
CLONE = DOSSIER / 'depot'
# Une copie de chaque musique reste sur le PC, puisque le dépôt est vidé.
COPIES = Path(os.environ.get('MM_COPIES', Path.home() / 'Music' / 'Ma Musique'))
JOURNAL = DOSSIER / 'journal.txt'
SITES = {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'}
TAILLE_MAX = 95 * 1024 * 1024   # GitHub refuse les fichiers de plus de 100 Mo

PYTHON = str(Path(sys.executable).with_name('python.exe')) if os.name == 'nt' else sys.executable
# Une connexion figée (PC sorti de veille, wifi coupé) est abandonnée au bout d'une minute sans rien recevoir.
ENVIRONNEMENT = dict(os.environ, GIT_TERMINAL_PROMPT='0', GCM_INTERACTIVE='never', PYTHONUTF8='1',
                     GIT_HTTP_LOW_SPEED_LIMIT='100', GIT_HTTP_LOW_SPEED_TIME='60')
DELAI_GIT = int(os.environ.get('MM_DELAI_GIT', 300))


def depot_prive():
    """Le dépôt privé de la personne à qui appartient cette copie du projet."""
    if 'MM_DEPOT' in os.environ:
        return os.environ['MM_DEPOT']
    reglages = Path(__file__).resolve().parent.parent / '.git' / 'config'
    nom = re.search(r'github\.com[:/]([\w-]+)/', reglages.read_text('utf-8')) if reglages.exists() else None
    if not nom:
        raise RuntimeError('à qui est cette copie ? Récupère le projet avec « git clone », pas en fichier zip')
    return f'https://github.com/{nom[1]}/ma-musique-prive.git'


def noter(texte):
    DOSSIER.mkdir(parents=True, exist_ok=True)
    lignes = JOURNAL.read_text('utf-8').splitlines()[-500:] if JOURNAL.exists() else []
    lignes.append(f'{datetime.now():%d/%m %H:%M:%S} {texte}')
    JOURNAL.write_text('\n'.join(lignes) + '\n', 'utf-8')
    if sys.stdout:
        print(lignes[-1], flush=True)


def lancer(commande, delai=1800, verifier=True):
    invisible = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    programme = subprocess.Popen(
        commande, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, text=True,
        encoding='utf-8', errors='replace', env=ENVIRONNEMENT, creationflags=invisible)
    try:
        sortie, erreurs = programme.communicate(timeout=delai)
    except subprocess.TimeoutExpired:
        # git lance d'autres programmes : il faut les arrêter aussi, sinon on attendrait leur réponse.
        if os.name == 'nt':
            subprocess.run(['taskkill', '/F', '/T', '/PID', str(programme.pid)], capture_output=True, creationflags=invisible)
        programme.kill()
        raise RuntimeError(f'{Path(commande[0]).stem} ne répond pas, nouvel essai dans une minute')
    resultat = subprocess.CompletedProcess(commande, programme.returncode, sortie, erreurs)
    if verifier and resultat.returncode:
        erreur = (resultat.stderr or resultat.stdout).strip().splitlines()
        raise RuntimeError(erreur[-1] if erreur else f'code {resultat.returncode}')
    return resultat


def git(*arguments, **options):
    return lancer(['git', '-C', str(CLONE), *arguments], **options).stdout.strip()


def synchroniser():
    if not (CLONE / '.git').exists():
        DOSSIER.mkdir(parents=True, exist_ok=True)
        lancer(['git', 'clone', depot_prive(), str(CLONE)])
        git('config', 'user.name', 'Ma Musique (PC)')
        git('config', 'user.email', 'pc@ma-musique.invalid')
        git('config', 'core.autocrlf', 'false')
    git('fetch', '--prune', 'origin', delai=DELAI_GIT)
    git('checkout', '-q', '-f', '-B', 'main', 'origin/main')
    git('reset', '-q', '--hard', 'origin/main')
    git('clean', '-qfd')


def envoyer(message):
    git('add', '-A')
    if not git('status', '--porcelain'):
        return
    git('commit', '-q', '-m', message)
    for essai in range(5):
        if lancer(['git', '-C', str(CLONE), 'push', '-q', 'origin', 'main'], verifier=False).returncode == 0:
            return
        git('pull', '-q', '--rebase', 'origin', 'main')   # le téléphone a écrit entre-temps
    raise RuntimeError('envoi vers GitHub impossible')


def propre(titre):
    """« GAZO - DIE (Clip officiel) » devient « GAZO - DIE »."""
    mots = r'clip|officiel|official|audio|vid[eé]o|lyrics?|paroles|visualizer'
    titre = re.sub(rf'\s*[\(\[][^\)\]]*\b(?:{mots})\b[^\)\]]*[\)\]]', '', titre, flags=re.I)
    titre = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '', titre)
    titre = re.sub(r'\.(wmv|mp4|mp3|mkv|avi|mov|webm|m4a)$', '', titre.strip(), flags=re.I)
    return titre.strip(' .-_')[:100] or 'Sans titre'


def libre(nom):
    """Chemin libre dans « musiques/ » pour ce nom."""
    dossier = CLONE / 'musiques'
    dossier.mkdir(exist_ok=True)
    chemin, n = dossier / f'{nom}.m4a', 2
    while chemin.exists():
        chemin, n = dossier / f'{nom} ({n}).m4a', n + 1
    return chemin


def meme_volume(source, cible, titre):
    lancer(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', str(source),
            '-map', '0:a:0', '-map', '0:v?', '-map_metadata', '0', '-metadata', f'title={titre}',
            '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '160k', '-ar', '44100',
            '-c:v', 'copy', '-disposition:v', 'attached_pic', '-movflags', '+faststart', str(cible)])


def verifier_lien(lien):
    adresse = urlparse(str(lien).strip())
    if adresse.scheme != 'https' or (adresse.hostname or '') not in SITES:
        raise RuntimeError('ce n’est pas un lien YouTube')
    return adresse


def telecharger(lien, dossier):
    """Télécharge une vidéo ou une playlist : [(fichier, titre, identifiant YouTube)]."""
    adresse = verifier_lien(lien)
    # Les titres passent par un fichier : dans le nom, Windows et yt-dlp les raccourcissent.
    titres = dossier / 'titres.txt'
    liste = adresse.path == '/playlist'
    commande = [
        PYTHON, '-m', 'yt_dlp', '--ignore-config', '--js-runtimes', 'node',
        '-f', 'bestaudio[ext=m4a]/bestaudio', '-x', '--audio-format', 'm4a',
        '--embed-metadata', '--embed-thumbnail', '--convert-thumbnails', 'jpg',
        '--match-filters', 'duration<3600', '--print-to-file', 'after_move:%(id)s\t%(title)s', str(titres),
        *(['--yes-playlist', '--playlist-end', '50', '--ignore-errors'] if liste else ['--no-playlist']),
        '-o', str(dossier / '%(id)s.%(ext)s'), '--', lien.strip()]
    resultat = lancer(commande, delai=3600, verifier=False)
    lignes = titres.read_text('utf-8').splitlines() if titres.exists() else []
    trouves = [(dossier / f'{numero}.m4a', titre, numero) for numero, _, titre in (l.partition('\t') for l in lignes)]
    trouves = [t for t in trouves if t[0].exists()]
    if not trouves:
        erreurs = [l for l in resultat.stderr.splitlines() if l.startswith('ERROR')]
        raise RuntimeError(re.sub(r'^ERROR: (\[[^\]]+\] [\w-]+: )?', '', erreurs[-1])[:200] if erreurs else 'rien à télécharger (vidéo de plus d’une heure ?)')
    return trouves


def traiter(demande):
    """Traite un fichier « demandes/xxx.json » et envoie le résultat."""
    try:
        contenu = json.loads(demande.read_text('utf-8'))
        lien, playlist = contenu['lien'], str(contenu.get('playlist') or '')[:60]
        noter(f'demande : {lien}')
        with tempfile.TemporaryDirectory() as temporaire:
            temporaire = Path(temporaire)
            prets = []
            for source, titre, numero in telecharger(lien, temporaire):
                nom = propre(titre)
                cible = temporaire / f'pret-{len(prets)}.m4a'
                meme_volume(source, cible, nom)
                if cible.stat().st_size > TAILLE_MAX:
                    noter(f'trop gros, ignoré : {nom}')
                    continue
                prets.append((nom, cible, numero))
            if not prets:
                raise RuntimeError('fichier trop gros pour GitHub')
            synchroniser()
            if not demande.exists():
                return   # annulée pendant le téléchargement
            for nom, cible, numero in prets:
                chemin = libre(nom)
                shutil.copy(cible, chemin)
                COPIES.mkdir(parents=True, exist_ok=True)
                shutil.copy(cible, COPIES / chemin.name)
                # L'appli garde le lien : elle reconnaît un son déjà là et peut le retélécharger.
                Path(f'{chemin}.json').write_text(
                    json.dumps({'playlist': playlist, 'lien': numero}, ensure_ascii=False), 'utf-8')
                noter(f'prêt : {chemin.stem}')
        demande.unlink()
        envoyer('Musiques prêtes')
    except Exception as erreur:   # une demande ratée ne doit pas bloquer les suivantes
        noter(f'échec : {erreur}')
        synchroniser()
        if not demande.exists():
            return
        try:
            lien = json.loads(demande.read_text('utf-8')).get('lien', '')
        except ValueError:
            lien = ''
        (CLONE / 'erreurs').mkdir(exist_ok=True)
        (CLONE / 'erreurs' / demande.name).write_text(
            json.dumps({'lien': lien, 'message': str(erreur)}, ensure_ascii=False), 'utf-8')
        demande.unlink()
        envoyer('Demande ratée')


def nettoyer():
    """Efface de l'historique les fichiers supprimés (donc déjà reçus par le téléphone)."""
    if not git('log', '--diff-filter=D', '--format=%h', '-1', 'HEAD', '--', 'musiques'):
        return
    tete = git('rev-parse', 'HEAD')
    neuf = git('commit-tree', 'HEAD^{tree}', '-m', 'Historique vidé')
    # N'écrase rien si le téléphone a écrit entre-temps : on réessaiera au tour suivant.
    envoi = lancer(['git', '-C', str(CLONE), 'push', '-q', f'--force-with-lease=main:{tete}', 'origin',
                    f'{neuf}:main'], verifier=False)
    if envoi.returncode == 0:
        synchroniser()
        git('reflog', 'expire', '--expire=now', '--all')
        git('gc', '-q', '--prune=now')
        noter('historique du dépôt vidé')


def tour():
    synchroniser()
    for demande in sorted((CLONE / 'demandes').glob('*.json')):
        traiter(demande)
    synchroniser()
    nettoyer()


def principal():
    une_fois = '--une-fois' in sys.argv
    if not une_fois:
        verrou = socket.socket()
        try:
            verrou.bind(('127.0.0.1', 47613))   # un seul programme à la fois
        except OSError:
            return
        noter('programme démarré')
    derniere = ''
    while True:
        try:
            tour()
            derniere = ''
        except Exception as erreur:
            if str(erreur) != derniere:   # pas la même ligne chaque minute sans internet
                noter(f'problème : {erreur}')
                derniere = str(erreur)
            if une_fois:
                raise
        if une_fois:
            return
        time.sleep(60)


if __name__ == '__main__':
    principal()
