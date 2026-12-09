#!/usr/bin/env bash
# Prepara y endurece una VM Ubuntu 24.04 (Oracle Ampere ARM64 o x86-64) para el sistema o para Jitsi.
# Aplica docs/despliegue.md §3: actualizaciones automáticas, SSH solo con llave, ufw, fail2ban, UTC y Docker oficial.
#
#   sudo bash preparar-vm.sh sistema      # VM 1: abre 80/443
#   sudo bash preparar-vm.sh jitsi        # VM 2: abre 80/443 y 10000/udp
#
# Es idempotente: se puede correr de nuevo sin daño. ANTES de cerrar la sesión SSH actual,
# comprueba desde otra terminal que puedes entrar con tu llave.
set -euo pipefail
ROL="${1:-}"; [[ "$ROL" == sistema || "$ROL" == jitsi ]] || { echo "uso: $0 sistema|jitsi" >&2; exit 2; }
[[ $EUID -eq 0 ]] || { echo "Córrelo con sudo" >&2; exit 2; }
ADMIN="${SUDO_USER:-ubuntu}"
paso() { printf '\n\e[1m== %s\e[0m\n' "$1"; }

paso "Comprobaciones"
# shellcheck source=/dev/null
. /etc/os-release
[[ "$ID" == ubuntu ]] || { echo "Se esperaba Ubuntu (encontrado: $ID)" >&2; exit 1; }
echo "Ubuntu $VERSION_ID · $(dpkg --print-architecture) · administrador: $ADMIN"
if [[ ! -s "/home/$ADMIN/.ssh/authorized_keys" ]]; then
  echo "El usuario $ADMIN no tiene llave SSH en ~/.ssh/authorized_keys: no se desactivan las contraseñas para no dejarte fuera." >&2
  exit 1
fi

paso "Actualizaciones"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get -y -q -o Dpkg::Options::=--force-confold full-upgrade
apt-get -y -q install unattended-upgrades fail2ban ufw ca-certificates curl gnupg

paso "Actualizaciones automáticas de seguridad (reinicio a las 04:00 UTC si hace falta)"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
cat > /etc/apt/apt.conf.d/52clinica-unattended <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF

paso "SSH solo con llave"
cat > /etc/ssh/sshd_config.d/10-clinica.conf <<EOF
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers $ADMIN
MaxAuthTries 3
X11Forwarding no
EOF
sshd -t
systemctl reload ssh

paso "Firewall (ufw)"
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw limit 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
[[ "$ROL" == jitsi ]] && ufw allow 10000/udp
ufw --force enable
# Las imágenes de Oracle traen reglas iptables propias que solo dejan pasar SSH. ufw ya controla el acceso:
# se quitan para que 80/443 respondan, y se conserva una copia.
if [[ -f /etc/iptables/rules.v4 ]] && ! grep -q 'clinica: reglas de Oracle desactivadas' /etc/iptables/rules.v4; then
  cp /etc/iptables/rules.v4 "/etc/iptables/rules.v4.oracle.$(date +%Y%m%d)"
  printf '# clinica: reglas de Oracle desactivadas; el firewall es ufw (copia en rules.v4.oracle.*)\n*filter\n:INPUT ACCEPT [0:0]\n:FORWARD ACCEPT [0:0]\n:OUTPUT ACCEPT [0:0]\nCOMMIT\n' > /etc/iptables/rules.v4
  echo "Reglas iptables de Oracle respaldadas y desactivadas (efecto completo tras reiniciar)."
fi
ufw status verbose

paso "fail2ban para SSH"
cat > /etc/fail2ban/jail.d/clinica.local <<'EOF'
[sshd]
enabled = true
maxretry = 5
findtime = 10m
bantime = 1h
EOF
systemctl enable --now fail2ban
systemctl restart fail2ban

paso "Hora en UTC"
timedatectl set-timezone UTC

paso "Docker oficial"
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  apt-get -y -q remove docker.io docker-compose docker-doc podman-docker containerd runc 2>/dev/null || true
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get -y -q install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
# Bitácoras de contenedores con rotación por omisión.
if [[ ! -f /etc/docker/daemon.json ]]; then
  printf '{\n  "log-driver": "json-file",\n  "log-opts": { "max-size": "10m", "max-file": "5" },\n  "live-restore": true\n}\n' > /etc/docker/daemon.json
  systemctl restart docker
fi
systemctl enable --now docker
docker version --format 'Docker {{.Server.Version}} ({{.Server.Arch}})'

if [[ "$ROL" == sistema ]]; then
  paso "Herramientas de respaldo (docs/operacion.md §3)"
  apt-get -y -q install age rclone postgresql-client-16 git
  if ! command -v node >/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get -y -q install nodejs
  fi
  id clinica-backup >/dev/null 2>&1 || useradd --system --shell /usr/sbin/nologin --home-dir /var/backups/clinica clinica-backup
  install -d -m 700 -o clinica-backup -g clinica-backup /var/backups/clinica
  install -d -m 750 -o root -g clinica-backup /etc/clinica
  # Memoria de intercambio: la compilación de Next en ARM la agradece.
  if [[ -z "$(swapon --show --noheadings)" ]]; then
    fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
fi

paso "Listo"
cat <<EOF
- Abre OTRA terminal y comprueba:  ssh $ADMIN@<ip>   (antes de cerrar esta)
- Revisa que la Security List de Oracle tenga abiertos los mismos puertos.
- Siguiente paso: docs/despliegue.md §$([[ "$ROL" == sistema ]] && echo 4 || echo 5).
EOF
