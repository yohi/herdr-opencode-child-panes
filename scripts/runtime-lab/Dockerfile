ARG BASE_IMAGE=herdr-opencode251-issue68:20261213-66e5760
FROM ${BASE_IMAGE}

USER root

RUN if ! grep -q '^issue68-lab:' /etc/passwd; then \
      printf '%s\n' 'issue68-lab:x:1001:1001:Issue 68 isolated runtime:/tmp/h:/bin/sh' >> /etc/passwd; \
    fi \
    && if ! grep -q '^issue68-lab:' /etc/group; then \
      printf '%s\n' 'issue68-lab:x:1001:' >> /etc/group; \
    fi \
    && install -d -o 1001 -g 1001 /home/issue68-lab /tmp/h /work /evidence

COPY --chown=1001:1001 plugin/ /opt/herdr-issue68-runtime-lab/plugin/
COPY --chown=1001:1001 provider/ /opt/herdr-issue68-runtime-lab/provider/
COPY --chown=1001:1001 container-entrypoint.sh root-shell.sh event-observer.mjs \
  /opt/herdr-issue68-runtime-lab/

RUN ln -s /opt/herdr-opencode-child-panes/node_modules /opt/herdr-issue68-runtime-lab/node_modules \
    && chmod 0755 /opt/herdr-issue68-runtime-lab/container-entrypoint.sh \
      /opt/herdr-issue68-runtime-lab/root-shell.sh

USER 1001:1001
ENV HOME=/tmp/h \
    XDG_CONFIG_HOME=/home/issue68-lab/.config \
    XDG_DATA_HOME=/home/issue68-lab/.local/share \
    XDG_CACHE_HOME=/home/issue68-lab/.cache \
    XDG_STATE_HOME=/home/issue68-lab/.local/state \
    HERDR_CONFIG_PATH=/home/issue68-lab/.config/herdr/config.toml \
    TERM=xterm-256color \
    TMPDIR=/tmp \
    BUN_TMPDIR=/tmp/opentui \
    PATH=/usr/local/bin:/usr/bin:/bin

WORKDIR /work
ENTRYPOINT ["/opt/herdr-issue68-runtime-lab/container-entrypoint.sh"]
