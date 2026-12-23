#!/bin/sh
# Sets up an agentbox host: k3s, whose sessions are Agent Sandboxes that run with the Sysbox runtime.
# It can run again without harm.
set -eu

SYSBOX_VERSION=0.7.1
SYSBOX_SHA256=9d6d5484f980d0a17f86c492c1262015c2afb66280bdb97215b79fde6a0261c5
K3S_VERSION=v1.36.5+k3s1
K3S_INSTALL_SHA256=46177d4c99440b4c0311b67233823a8e8a2fc09693f6c89af1a7161e152fbfad
AGENT_SANDBOX_VERSION=v1.0.13
AGENT_SANDBOX_SHA256=b4c76466c0e16899cde929fb4bb244012789fa7883c6715aa9fc37f1c189bdb1
AGENT_SANDBOX_IMAGE_DIGEST=sha256:28496b7eae1e878f19e66e268906da2b1d029701ef684ac3bd6514f124a3715d
STATE=/var/lib/agentbox

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates fuse3 jq >/dev/null

if ! command -v sysbox-runc >/dev/null; then
  curl -fsSLo /tmp/sysbox.deb "https://github.com/nestybox/sysbox/releases/download/v$SYSBOX_VERSION/sysbox-ce_${SYSBOX_VERSION}.linux_amd64.deb"
  echo "$SYSBOX_SHA256  /tmp/sysbox.deb" | sha256sum -c -
  apt-get install -y -qq /tmp/sysbox.deb >/dev/null
  rm /tmp/sysbox.deb
fi

# Ubuntu's fusermount3 profile forbids the FUSE mounts Sysbox makes for each container.
if [ -f /etc/apparmor.d/fusermount3 ]; then
  printf '%s\n' 'mount fstype=fuse -> /var/lib/sysboxfs/**,' 'umount /var/lib/sysboxfs/**,' > /etc/apparmor.d/local/fusermount3
  apparmor_parser -r /etc/apparmor.d/fusermount3
fi

mkdir -p /var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d "$STATE/storage"
install -d -o 1000 -g 1000 "$STATE/claude" "$STATE/gh" "$STATE/git" "$STATE/pnpm-store"
cat > /var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d/sysbox.toml <<'TOML'
[plugins."io.containerd.cri.v1.runtime".containerd.runtimes.sysbox-runc]
  runtime_type = "io.containerd.runc.v2"
[plugins."io.containerd.cri.v1.runtime".containerd.runtimes.sysbox-runc.options]
  BinaryName = "/usr/bin/sysbox-runc"
  SystemdCgroup = true
TOML

# The Kubernetes API answers the host and its pods only; the CLI reaches it through an SSH tunnel.
cat > /usr/local/sbin/agentbox-api-guard <<'GUARD'
#!/bin/sh
iptables -C INPUT -p tcp --dport 6443 -j AGENTBOX-API 2>/dev/null && exit 0
iptables -N AGENTBOX-API
iptables -A AGENTBOX-API -s 127.0.0.0/8 -j RETURN
iptables -A AGENTBOX-API -s 10.42.0.0/16 -j RETURN
iptables -A AGENTBOX-API -j DROP
iptables -I INPUT -p tcp --dport 6443 -j AGENTBOX-API
ip6tables -I INPUT -p tcp --dport 6443 ! -s ::1 -j DROP
GUARD
chmod 755 /usr/local/sbin/agentbox-api-guard
cat > /etc/systemd/system/agentbox-api-guard.service <<'UNIT'
[Unit]
Description=Close the Kubernetes API to all but the host and its pods
Before=k3s.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/agentbox-api-guard

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable agentbox-api-guard.service >/dev/null 2>&1
systemctl restart agentbox-api-guard.service

# One node needs no VXLAN, whose port would let peers send packets with pod addresses.
if ! command -v k3s >/dev/null; then
  curl -fsSLo /tmp/k3s-install.sh "https://raw.githubusercontent.com/k3s-io/k3s/$(echo "$K3S_VERSION" | sed 's/+/%2B/')/install.sh"
  echo "$K3S_INSTALL_SHA256  /tmp/k3s-install.sh" | sha256sum -c -
  INSTALL_K3S_VERSION="$K3S_VERSION" sh /tmp/k3s-install.sh server \
    --flannel-backend host-gw \
    --write-kubeconfig-mode 600 \
    --secrets-encryption \
    --default-local-storage-path "$STATE/storage" \
    --disable traefik --disable servicelb >/dev/null
  rm /tmp/k3s-install.sh
fi

# A pod can be created once the node is ready and the default service account exists.
until k3s kubectl get nodes 2>/dev/null | grep -q ' Ready'; do sleep 2; done
until k3s kubectl get serviceaccount default >/dev/null 2>&1; do sleep 2; done
k3s kubectl apply -f - >/dev/null <<'YAML'
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: sysbox-runc
handler: sysbox-runc
YAML

curl -fsSLo /tmp/agent-sandbox.yaml "https://github.com/kubernetes-sigs/agent-sandbox/releases/download/$AGENT_SANDBOX_VERSION/sandbox.yaml"
echo "$AGENT_SANDBOX_SHA256  /tmp/agent-sandbox.yaml" | sha256sum -c -
sed -i "s#agent-sandbox-controller:$AGENT_SANDBOX_VERSION#agent-sandbox-controller@$AGENT_SANDBOX_IMAGE_DIGEST#" /tmp/agent-sandbox.yaml
k3s kubectl apply -f /tmp/agent-sandbox.yaml >/dev/null
rm /tmp/agent-sandbox.yaml
k3s kubectl -n agent-sandbox-system rollout status deployment/agent-sandbox-controller --timeout=5m >/dev/null
