#!/bin/bash

# CEC Panasonic Ampli - using cec-follower with corrected options for your version
# Script fonctionnel de Grok intégré dans le plugin Homebridge IR Amplifier

LOG_FILE="/tmp/cec-panasonic-ampli.log"

log() {
    echo "$(date '+%Y-%m-%d %H:%M:%S') - $1" | tee -a "$LOG_FILE"
}

notify_homebridge() {
    local action="$1"
    local value="$2"
    local dir="/var/lib/homebridge/cec-inbox"
    mkdir -p "$dir"
    chown homebridge:homebridge "$dir"
    chmod 775 "$dir"

    # Un fichier par appui : le suivant n'écrase pas le précédent,
    # et cec-follower n'attend pas que Homebridge ait lu.
    local id
    id="$(date +%s%N)-$$"
    local json_data="{\"action\":\"$action\",\"value\":\"$value\",\"timestamp\":$(date +%s)}"
    echo "$json_data" > "$dir/$id.tmp"
    chown homebridge:homebridge "$dir/$id.tmp"
    chmod 644 "$dir/$id.tmp"
    mv "$dir/$id.tmp" "$dir/$id.json"
    log "📱 Notified Homebridge: $action=$value"
}

report_cec_audio_status() {
    # Ne pas appeler cec-ctl ici : cec-follower possède déjà /dev/cec0.
    log "📶 CEC audio status (follower) volume=$1 mute=$2"
}

# OSD TV : compteur 0–100 indépendant du volume HomeKit (startupVolume=7, OCR, etc.)
adjust_cec_osd_volume() {
    local delta="$1"
    local vol=50
    local mute=0
    [ -f /var/lib/homebridge/cec-last-volume ] && vol=$(cat /var/lib/homebridge/cec-last-volume)
    [ -f /var/lib/homebridge/cec-last-mute ] && mute=$(cat /var/lib/homebridge/cec-last-mute)
    [[ "$vol" =~ ^[0-9]+$ ]] || vol=50
    vol=$((vol + delta))
    [ "$vol" -gt 100 ] && vol=100
    [ "$vol" -lt 0 ] && vol=0
    mute=0
    echo "$vol" > /var/lib/homebridge/cec-last-volume
    echo "$mute" > /var/lib/homebridge/cec-last-mute
    report_cec_audio_status "$vol" "$mute"
}

sync_cec_audio_from_homebridge() {
    local audio_file="/var/lib/homebridge/homebridge-to-cec-audio.json"
    if [ ! -f "$audio_file" ]; then
        return
    fi

    local mute
    mute=$(jq -r '.mute' "$audio_file" 2>/dev/null)
    rm -f "$audio_file"

    # Mute uniquement. Le volume HomeKit (init à 7 crans) ne doit pas remplacer l'OSD relatif.
    [ "$mute" = "1" ] || mute=0
    local prev_mute=0
    [ -f /var/lib/homebridge/cec-last-mute ] && prev_mute=$(cat /var/lib/homebridge/cec-last-mute)
    [ "$prev_mute" = "1" ] || prev_mute=0
    if [ "$mute" = "$prev_mute" ]; then
        return
    fi

    local vol=50
    [ -f /var/lib/homebridge/cec-last-volume ] && vol=$(cat /var/lib/homebridge/cec-last-volume)
    [[ "$vol" =~ ^[0-9]+$ ]] || vol=50
    echo "$mute" > /var/lib/homebridge/cec-last-mute
    report_cec_audio_status "$vol" "$mute"
}

LAST_GIVE_AUDIO_REPLY=0

reply_give_audio_status() {
    local now
    now=$(date +%s)
    if [ $((now - LAST_GIVE_AUDIO_REPLY)) -lt 1 ]; then
        return
    fi
    LAST_GIVE_AUDIO_REPLY=$now

    local vol=50
    local mute=0
    [ -f /var/lib/homebridge/cec-last-volume ] && vol=$(cat /var/lib/homebridge/cec-last-volume)
    [ -f /var/lib/homebridge/cec-last-mute ] && mute=$(cat /var/lib/homebridge/cec-last-mute)
    [[ "$vol" =~ ^[0-9]+$ ]] || vol=50
    [ "$mute" = "1" ] || mute=0
    log "📥 Give Audio Status (0x71) → reply volume=${vol} mute=${mute}"
    report_cec_audio_status "$vol" "$mute"
} 

# Fonction pour lire l'état de Homebridge et synchroniser l'état CEC
sync_cec_state_from_homebridge() {
    local state_file="/var/lib/homebridge/homebridge-to-cec.json"
    
    if [ -f "$state_file" ]; then
        # Lire l'état de Homebridge
        local power_state=$(jq -r '.power' "$state_file" 2>/dev/null)
        local timestamp=$(jq -r '.timestamp' "$state_file" 2>/dev/null)
        
        if [ "$power_state" = "on" ] || [ "$power_state" = "off" ]; then
            log "📡 Homebridge state: $power_state (timestamp: $timestamp)"
            
            # Mettre à jour l'état CEC en conséquence
            if [ "$power_state" = "on" ]; then
                log "🔋 Homebridge power ON — pas de cec-ctl (follower garde l'Audio System)"
            else
                log "🛑 Amp électrique OFF — on garde l'Audio System CEC (pas de standby, sinon la TV coupe le son)"
            fi
            
            # Supprimer le fichier après traitement
            rm -f "$state_file"
        else
            # Vérifier s'il y a une commande HDMI1
            local action=$(jq -r '.action' "$state_file" 2>/dev/null)
            if [ "$action" = "hdmi1" ]; then
                log "📺 Homebridge requested HDMI1 — ignoré (cec-ctl casserait le follower)"
                rm -f "$state_file"
            fi
        fi
    fi
}

log "🎛️ CEC Panasonic Ampli - using cec-follower"

mkdir -p /var/lib/homebridge
# Compteur OSD : ne pas repartir d'un reliquat HomeKit (7) / volume=2, sinon la TV lâche le SAM.
echo 50 > /var/lib/homebridge/cec-last-volume
echo 0 > /var/lib/homebridge/cec-last-mute

# Vérifier que cec-ctl et cec-follower sont disponibles
if ! command -v cec-ctl &> /dev/null; then
    log "ERROR: cec-ctl not found. Please install cec-utils"
    exit 1
fi

if ! command -v cec-follower &> /dev/null; then
    log "ERROR: cec-follower not found. Please install cec-utils"
    exit 1
fi

# Vérifier que le device CEC existe
if [ ! -e "/dev/cec0" ]; then
    log "ERROR: CEC device /dev/cec0 not found"
    exit 1
fi

# 1. Configure Audio System
log "🔧 Configuring Audio System..."
cec-ctl -d /dev/cec0 --audio -o "Panasonic HT" >/dev/null 2>&1
sleep 1
cec-ctl -d /dev/cec0 --audio -V 008045 >/dev/null 2>&1
sleep 1
cec-ctl -d /dev/cec0 --cec-version-1.4 >/dev/null 2>&1
sleep 1

# 2. Audio System pour Vol±. PAS d'ARC : le Pi est en HDMI 3 (3.0.0.0), pas le port ARC.
# cec-ctl pendant cec-follower fait tomber l'adresse logique → plus de Vol± / plus d'IR.
log "📡 Setting Features (SAM, no ARC)..."
cec-ctl -d /dev/cec0 --audio --feat-set-audio-rate >/dev/null 2>&1
cec-ctl -d /dev/cec0 --audio --feat-set-system-audio-mode >/dev/null 2>&1

# 3. Verification
log "📊 Verification..."
CEC_SCAN=$(cec-ctl -d /dev/cec0 -S 2>&1)
echo "$CEC_SCAN" | tee -a "$LOG_FILE"

# 4. Démarrer la synchronisation périodique de l'état CEC avec Homebridge
log "🔄 Starting periodic CEC state synchronization with Homebridge..."
(
    while true; do
        sleep 10  # Vérifier toutes les 10 secondes
        sync_cec_state_from_homebridge
    done
) &
SYNC_PID=$!

log "🔄 Starting CEC audio status watcher..."
(
    while true; do
        sleep 0.2
        sync_cec_audio_from_homebridge
    done
) &
AUDIO_PID=$!

# 5. Start cec-follower with options from your system's usage (-v -w -m -s) and parse output in real-time
log "📡 Starting cec-follower monitoring (with verbose, wall-clock timestamps, show-msgs, show-state) - Ctrl+C to stop"
log "🎛️ Select 'Home Cinema' in VIERA Link and test volume/power!"

# Ne pas logger chaque ligne : le pipe trop lent fait jeter des Vol±
# (« events were lost ») pendant que le switch coupe l'entrée ~1 s / 10 s.
# from / tv_power restent dans cette boucle : le pwr-state est sur la ligne suivante.
#
# L'ampli s'éteint quand la TV passe en veille, sauf si l'Apple TV est encore allumée.
# - Télécommande TV, Apple TV encore en lecture : l'ampli reste allumé (musique sans écran).
# - Apple TV qui s'endort seule pendant que la TV reste allumée : l'ampli reste allumé.
# - TV éteinte et Apple TV déjà en veille, y compris si elle l'était déjà au démarrage :
#   l'ampli s'éteint.
from=""
tv_power=""
playback_power=""
playback_off=0
playback_kept=0

# Au démarrage l'Apple TV peut déjà être en veille. Sans cette lecture,
# playback_power reste vide et la mise en veille de la TV ne coupe plus l'ampli.
playback_scan=$(printf '%s\n' "$CEC_SCAN" | awk '
    /Playback Device/ { in_playback=1 }
    /Topology:/ { in_playback=0 }
    in_playback && /Power Status/ { print; exit }
')
case "${playback_scan,,}" in
    *standby*)
        playback_power=standby
        ;;
    *": on"*|*" on "*)
        playback_power=on
        ;;
esac
log "État initial Apple TV: ${playback_power:-inconnu}"

note_playback_on() {
    if [ "$playback_power" != on ]; then
        log "🔋 Apple TV allumée"
    fi
    playback_power=on
    playback_kept=0
}

amp_off_both() {
    if [ "$playback_off" = 1 ]; then
        return
    fi
    playback_off=1
    playback_kept=0
    log "🛑 $1"
    notify_homebridge "power" "standby"
}

note_playback_off() {
    local why="$1"
    playback_power=standby
    if [ "$tv_power" = standby ]; then
        amp_off_both "TV et Apple TV en veille — ampli off"
        return
    fi
    if [ "$playback_kept" = 1 ]; then
        return
    fi
    playback_kept=1
    if [ "$tv_power" = on ]; then
        log "🛑 Apple TV veille (${why}) — TV allumée, ampli inchangé"
    else
        log "🛑 Apple TV veille (${why}) — état TV inconnu, ampli inchangé"
    fi
}

note_tv_standby() {
    local already_standby=0
    [ "$tv_power" = standby ] && already_standby=1
    tv_power=standby
    # L'ampli reste allumé seulement si l'Apple TV est encore en lecture.
    # Veille déjà constatée, ou état jamais vu en marche : la TV éteinte coupe l'ampli.
    if [ "$playback_power" = on ]; then
        if [ "$already_standby" = 1 ]; then
            return
        fi
        log "🛑 TV veille (${from:-inconnu}) — Apple TV encore allumée, ampli inchangé"
        return
    fi
    amp_off_both "TV en veille — ampli off"
}

note_tv_on() {
    if [ "$tv_power" = on ]; then
        return
    fi
    tv_power=on
    playback_off=0
    log "🔋 TV allumée"
    notify_homebridge "power" "on"
}

# L'adaptateur perd parfois son adresse logique (LA mask 0). La télécommande
# n'a alors plus d'Audio System à qui envoyer les Vol±. On quitte : systemd
# relance ce script, qui reprend le rôle. Si le HDMI ne répond pas (TV éteinte),
# les essais sont espacés.
reclaim_audio_role() {
    local now last=0
    now=$(date +%s)
    if [ -f /var/lib/homebridge/cec-audio-reclaim ]; then
        last=$(tr -cd '0-9' < /var/lib/homebridge/cec-audio-reclaim)
        [ -n "$last" ] || last=0
    fi
    echo "$now" > /var/lib/homebridge/cec-audio-reclaim
    if [ "$last" -gt 0 ] && [ $((now - last)) -lt 120 ]; then
        log "Rôle Audio System toujours absent — nouvel essai dans 90 s"
        sleep 90
    else
        log "Rôle Audio System perdu — relance pour le reprendre"
    fi
}

lost_since=0
cec-follower -d /dev/cec0 -v -w -m -s | while true; do
    if [ "$lost_since" -gt 0 ] && [ $(( $(date +%s) - lost_since )) -ge 3 ]; then
        reclaim_audio_role
        break
    fi
    IFS= read -r -t 2 line
    read_status=$?
    if [ "$read_status" -gt 128 ]; then
        continue
    fi
    if [ "$read_status" -ne 0 ]; then
        log "cec-follower arrêté"
        break
    fi
    [ -z "$line" ] && continue
    low="${line,,}"

    # L'émetteur est avant la flèche. « TV (0) » dans la destination ne compte pas.
    sender="${low%%->*}"
    case "$sender" in
        *"playback device"*)
            from=playback
            ;;
        *"tv (0)"*|*"tv to all"*|*"tv to audio system"*|*"tv to broadcast"*)
            from=tv
            ;;
    esac

    case "$low" in
        *"ui-cmd: volume-up"*)
            log "🔊 VOLUME UP"
            notify_homebridge "volume" "up"
            ;;
        *"ui-cmd: volume-down"*)
            log "🔉 VOLUME DOWN"
            notify_homebridge "volume" "down"
            ;;
        *"ui-cmd: mute"*)
            log "🔇 MUTE"
            notify_homebridge "mute" "toggle"
            ;;
        *"ui-cmd: power-on"*)
            if [ "$from" = playback ]; then
                note_playback_on
            else
                tv_power=on
            fi
            playback_off=0
            log "🔋 POWER ON"
            notify_homebridge "power" "on"
            ;;
        *"ui-cmd: power-off"*)
            if [ "$from" = playback ]; then
                note_playback_off "commande"
            else
                note_tv_standby
            fi
            ;;
        *"standby"*"0x36"*)
            if [ "$from" = playback ]; then
                note_playback_off "commande"
            else
                note_tv_standby
            fi
            ;;
        *"pwr-state: standby ("*|*"in transition on to standby"*)
            if [ "$from" = playback ]; then
                note_playback_off "état"
            elif [ "$from" = tv ]; then
                note_tv_standby
            fi
            ;;
        *"pwr-state: on ("*|*"in transition standby to on"*|*"active_source"*|*"set_stream_path"*|*"system_audio_mode_request"*|*"image-view-on"*|*"image view on"*)
            # La Samsung ne broadcast pas « power on » avec sa télécommande.
            # Après une veille, une reprise de source TV suffit.
            if [ "$from" = playback ]; then
                note_playback_on
                continue
            fi
            [ "$from" = tv ] || continue
            note_tv_on
            ;;
        *"request_arc_initiation"*|*"request-arc-initiation"*)
            log "⛔ ARC ignoré"
            ;;
        *"la mask: 0x0000"*|*"pa: f.f.f.f"*)
            log "EVENT: $line"
            if [ "$lost_since" -eq 0 ]; then
                lost_since=$(date +%s)
                log "Rôle Audio System perdu — reprise automatique"
            fi
            ;;
        *"la mask: 0x"*)
            lost_since=0
            ;;
        *"events were lost"*)
            log "EVENT: $line"
            ;;
    esac
done

# Nettoyer le processus de synchronisation et libérer /dev/cec0
# avant que systemd relance la prise du rôle Audio System.
log "🔄 Stopping CEC state synchronization..."
kill $SYNC_PID 2>/dev/null
kill $AUDIO_PID 2>/dev/null
pkill -x cec-follower 2>/dev/null || true
sleep 0.4

log "CEC Panasonic Ampli service stopped"
