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
cec-ctl -d /dev/cec0 -S 2>&1 | tee -a "$LOG_FILE"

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
# Musique sans écran : la télécommande TV met seulement la TV en veille, l'Apple TV
# continue de jouer via l'extracteur Toslink. L'ampli ne suit cette veille.
# La télécommande Apple envoie le Standby et le power-off de la TV en même temps :
# là, l'ampli s'éteint.
from=""
tv_power=""
playback_off=0

amp_off_from_appletv() {
    if [ "$playback_off" = 1 ]; then
        return
    fi
    playback_off=1
    tv_power=standby
    log "🛑 $1"
    notify_homebridge "power" "standby"
}

tv_standby_keep_amp() {
    if [ "$tv_power" = standby ]; then
        return
    fi
    tv_power=standby
    log "🛑 TV veille (${from:-inconnu}) — ampli inchangé"
}

cec-follower -d /dev/cec0 -v -w -m -s | while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    low="${line,,}"

    case "$low" in
        *"tv to all"*|*"tv to audio system"*)
            from=tv
            ;;
        *"playback device"*)
            from=playback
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
            playback_off=0
            log "🔋 POWER ON"
            notify_homebridge "power" "on"
            ;;
        *"ui-cmd: power-off"*)
            if [ "$from" = playback ]; then
                amp_off_from_appletv "Apple TV power off — ampli off"
            else
                tv_standby_keep_amp
            fi
            ;;
        *"standby"*"0x36"*)
            if [ "$from" = playback ]; then
                amp_off_from_appletv "Apple TV veille — ampli off"
            else
                tv_standby_keep_amp
            fi
            ;;
        *"pwr-state: standby ("*|*"in transition on to standby"*)
            if [ "$from" = playback ]; then
                amp_off_from_appletv "Apple TV veille — ampli off"
            elif [ "$from" = tv ]; then
                tv_standby_keep_amp
            fi
            ;;
        *"pwr-state: on ("*|*"in transition standby to on"*|*"active_source"*|*"set_stream_path"*|*"system_audio_mode_request"*)
            # La Samsung ne broadcast pas « power on » avec sa télécommande.
            # Après une veille, une reprise de source TV suffit. L'Apple TV est ignorée.
            [ "$from" = tv ] || continue
            [ "$tv_power" = on ] && continue
            tv_power=on
            playback_off=0
            log "🔋 TV allumée"
            notify_homebridge "power" "on"
            ;;
        *"request_arc_initiation"*|*"request-arc-initiation"*)
            log "⛔ ARC ignoré"
            ;;
        *"events were lost"*|*"pa: f.f.f.f"*)
            log "EVENT: $line"
            ;;
    esac
done

# Nettoyer le processus de synchronisation
log "🔄 Stopping CEC state synchronization..."
kill $SYNC_PID 2>/dev/null
kill $AUDIO_PID 2>/dev/null

log "CEC Panasonic Ampli service stopped"
