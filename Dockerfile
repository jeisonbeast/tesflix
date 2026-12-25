# TesFlix for PC: the Windows app the server hands out at /pc (pure Go,
# cross-compiled here; go-winres adds the icon and its manifest; it runs as
# the user and asks Windows for admin itself, for setup).
FROM golang:1.27-bookworm AS pcapp
WORKDIR /src
RUN go install github.com/tc-hib/go-winres@v0.3.3
COPY pc/go.mod pc/go.sum ./
RUN go mod download
COPY pc/ ./
RUN go-winres make --in winres/winres.json --arch amd64 \
 && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-H windowsgui -s -w" -o /out/TesFlixSetup.exe . \
 && ls -l /out/TesFlixSetup.exe

# tc-chiaki: the PlayStation Remote Play helper (ps/), built on chiaki-ng's
# library (AGPL-3.0). Its source ships in the image under /app/src/tc-chiaki.
FROM debian:bookworm AS chiaki
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake pkg-config git ca-certificates \
      python3 python3-protobuf protobuf-compiler libssl-dev libopus-dev libjson-c-dev libminiupnpc-dev libevent-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
ARG CHIAKI_NG_TAG=v1.10.1
RUN git clone --depth 1 --branch ${CHIAKI_NG_TAG} https://github.com/streetpea/chiaki-ng.git chiaki-ng \
 && cd chiaki-ng && git submodule update --init --depth 1 third-party/nanopb third-party/jerasure third-party/gf-complete third-party/curl
COPY ps/ ./tc/
RUN cmake -S tc -B build -DCMAKE_BUILD_TYPE=Release -DCHIAKI_SRC=/src/chiaki-ng \
 && cmake --build build -j"$(nproc)" --target tc-chiaki \
 && strip build/tc-chiaki && ls -l build/tc-chiaki

# tc-moonlight: the PC game streaming helper (pc-stream/), a Moonlight client on
# moonlight-common-c (GPL-3.0), pinned to the commit moonlight-qt v6.2.0 ships.
# Its source ships in the image under /app/src/tc-moonlight.
FROM debian:bookworm AS moonlight
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates libssl-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
ARG MLC_COMMIT=f900dd4767759c7b9d0e93bcea666b55c69ea62f
RUN git init -q moonlight-common-c && cd moonlight-common-c \
 && git remote add origin https://github.com/moonlight-stream/moonlight-common-c.git \
 && git fetch -q --depth 1 origin ${MLC_COMMIT} && git checkout -q FETCH_HEAD \
 && git submodule update --init -q
COPY pc-stream/ ./tc/
RUN cmake -S tc -B build -DCMAKE_BUILD_TYPE=Release -DMLC_SRC=/src/moonlight-common-c -DMLC_COMMIT=${MLC_COMMIT} \
 && cmake --build build -j"$(nproc)" --target tc-moonlight \
 && strip build/tc-moonlight && ls -l build/tc-moonlight && build/tc-moonlight params

# chrome-sandbox: the helper Chrome's sandbox starts through, for Browser (docker/chrome-sandbox.c says why it is ours).
FROM moonlight AS chromebox
COPY docker/chrome-sandbox.c ./
RUN gcc -O2 -Wall -Wextra -Werror -static -o /chrome-sandbox chrome-sandbox.c

# go-librespot: Spotify's control player (GPL-3.0), which does search, the library and
# telling Spotify's web player what to play (lib/spotify.js). Pinned to one commit; its
# source ships in the image under /app/src/go-librespot.
FROM golang:1.27-bookworm AS spotctl
RUN apt-get update  && apt-get install -y --no-install-recommends git ca-certificates pkg-config libogg-dev libvorbis-dev libflac-dev libmpg123-dev libasound2-dev  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
ARG GO_LIBRESPOT_COMMIT=15c537ae17d488bdf4ce7a6b465666773f087869
RUN git init -q go-librespot && cd go-librespot  && git remote add origin https://github.com/devgianlu/go-librespot.git  && git fetch -q --depth 1 origin ${GO_LIBRESPOT_COMMIT} && git checkout -q FETCH_HEAD  && CGO_ENABLED=1 go build -trimpath -ldflags "-s -w" -o /out/go-librespot ./cmd/daemon  && rm -rf .git && ls -l /out/go-librespot

FROM node:26-bookworm-slim AS base

# ffmpeg does the remux/transcode (ffprobe comes with it). The VA-API drivers let
# VIDEO_ENCODER=h264_vaapi (Intel/AMD iGPU) work when /dev/dri is passed through;
# harmless otherwise. The last line is what tc-chiaki and tc-moonlight need at run time.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates intel-media-va-driver mesa-va-drivers \
      libopus0 libjson-c5 libminiupnpc17 libevent-2.1-7 libssl3 \
 && rm -rf /var/lib/apt/lists/*

# Spotify: its own web player is the only thing Spotify lets play, so it runs in Chrome on
# a screen nobody sees (Xvfb) with a sound card that goes nowhere but can be recorded
# (PulseAudio). The libraries on the first line are what go-librespot needs at run time.
# Chrome itself is NOT in the image: Google's terms don't let it be passed on. It is installed
# here only so that everything it depends on comes with it, and taken out again in the same
# step (so no layer holds it). What stays is Google's package list and key; the container
# fetches Chrome from Google as it starts (docker-entrypoint.sh).
RUN apt-get update  && apt-get install -y --no-install-recommends libogg0 libvorbis0a libvorbisfile3 libflac12 libmpg123-0 libasound2       xvfb pulseaudio pulseaudio-utils fonts-liberation curl gnupg  && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google.gpg  && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google.gpg] https://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/chrome.list  && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable  && apt-get purge -y gnupg curl && apt-get autoremove -y  && dpkg --purge google-chrome-stable && rm -f /etc/apt/sources.list.d/google-chrome.list /etc/cron.daily/google-chrome  && rm -rf /var/lib/apt/lists/* && ! command -v google-chrome-stable

# yt-dlp for YouTube streams (standalone build; the server also updates it daily,
# since YouTube changes often). It runs YouTube's player scripts with Node.
# It lives in its own folder so the unprivileged user TesFlix runs as can replace it.
# The build takes one known version and checks its checksum (Dependabot can't see this
# line: raise both together, from the release's SHA2-256SUMS file).
ADD --chmod=755 --checksum=sha256:249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d     https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp_linux /opt/yt-dlp/yt-dlp
ENV PATH=/opt/yt-dlp:$PATH
RUN yt-dlp --version

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js ./
COPY lib ./lib
COPY public ./public
# In the place of Google's own helper, which Chrome's package then puts beside it (.distrib) at every install.
RUN dpkg-divert --local --rename --add /opt/google/chrome/chrome-sandbox
COPY --from=chromebox --chmod=4755 /chrome-sandbox /opt/google/chrome/chrome-sandbox
COPY --from=pcapp /out/TesFlixSetup.exe ./pc-bin/TesFlixSetup.exe
COPY --from=chiaki /src/build/tc-chiaki /usr/local/bin/tc-chiaki
COPY ps/ ./src/tc-chiaki/
COPY --from=moonlight /src/build/tc-moonlight /usr/local/bin/tc-moonlight
COPY pc-stream/ ./src/tc-moonlight/
COPY --from=spotctl /out/go-librespot /usr/local/bin/go-librespot
COPY --from=spotctl /src/go-librespot ./src/go-librespot/

# CI builds this stage first: the tests run against the ffmpeg in this image,
# which is the one that will serve the car.
FROM base AS test
COPY test ./test
COPY tools ./tools
# (/tmp in memory: what the tests leave there, some 500 MB, stays out of the layer, and so out of the build's cache.)
RUN --mount=type=tmpfs,target=/tmp npm test

FROM base AS app
ARG GIT_SHA=dev
# The branch the image is built from: `dev` for the :dev image (dev mode's trials on by default: lib/stage.js), else release.
ARG TESFLIX_CHANNEL=release
# TESCAST_BUILD as well: a server from before the rename (0.4) reads it from the newest image to tell of an update.
ENV NODE_ENV=production PORT=8080 CONFIG_DIR=/config TESFLIX_BUILD=$GIT_SHA TESCAST_BUILD=$GIT_SHA TESFLIX_CHANNEL=$TESFLIX_CHANNEL
EXPOSE 8080
VOLUME /config
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Starts as root only to hand /config to PUID:PGID (default 99:100), then drops to that user.
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
