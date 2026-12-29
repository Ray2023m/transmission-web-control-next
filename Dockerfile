# Transmission 4.1.5 + rewritten web UI (JSON-RPC 2.0 native).
# UI layout inspired by ronggang/transmission-web-control (archived, MIT);
# this is an independent rewrite, not the original project.
# Base supports TRANSMISSION_WEB_HOME (docs.linuxserver.io/images/docker-transmission).
FROM lscr.io/linuxserver/transmission:4.1.5

COPY web/ /transmission-web-control-next/
ENV TRANSMISSION_WEB_HOME=/transmission-web-control-next/
