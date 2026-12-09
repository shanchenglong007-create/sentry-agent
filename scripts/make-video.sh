#!/usr/bin/env bash
# Build the demo video from REAL screenshots of the running app.
# Usage: ./scripts/make-video.sh
# Inputs (all must be real captures of the live app, see screenshots/CAPTURE.md):
#   screenshots/01-empty.png        landing page, no memo yet
#   screenshots/02-usdc.png         USDC memo, 79/100 CAUTION
#   screenshots/03-bonk.png         BONK memo, 78/100 CAUTION
#   screenshots/04-wallet.png       wallet overview, real on-chain holdings
#   screenshots/05-how-it-works.png "How it decides" section, live page
# Output: demo.mp4 (1280x720, 150s; no audio — captions carry the story).
# The script never invents frames: if a required screenshot is missing
# it stops and says which one, instead of substituting a mockup.
set -euo pipefail
cd "$(dirname "$0")/.."
for f in screenshots/01-empty.png screenshots/02-usdc.png screenshots/03-bonk.png screenshots/04-wallet.png screenshots/05-how-it-works.png; do
  if [ ! -f "$f" ]; then echo "MISSING: $f — capture it first (see screenshots/CAPTURE.md)"; exit 1; fi
done
command -v ffmpeg >/dev/null || { echo "ffmpeg not found"; exit 1; }
FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
printf '%s' '1. One input, one button - paste a mint, or type a name like BONK' > "$TMP/c1.txt"
printf '%s' '2. USDC: 79/100 CAUTION - top-pool $14.75M, trend down, honeypot unknown' > "$TMP/c2.txt"
printf '%s' '3. BONK: 78/100 CAUTION - mint revoked, top-10 holders 41 percent, trend down' > "$TMP/c3.txt"
printf '%s' '4. Wallet overview - real on-chain holdings priced live, PnL honestly unknown' > "$TMP/c4.txt"
printf '%s' '5. Unknown never means safe - unknowns cap the score at 79' > "$TMP/c5.txt"
# Caption helper: drawtext from a text file (colons in the text would
# break the filter syntax if passed inline).
cap() { echo "drawtext=fontfile=$FONT:textfile=$TMP/c$1.txt:fontcolor=white:fontsize=26:box=1:boxcolor=black@0.6:x=(w-text_w)/2:y=h-64"; }
CAP1=$(cap 1); CAP2=$(cap 2); CAP3=$(cap 3); CAP4=$(cap 4); CAP5=$(cap 5)
# 5 shots x 30s = 150s (2:30), under the 3-minute limit.
ffmpeg -y -loglevel error \
  -loop 1 -t 30 -i screenshots/01-empty.png \
  -loop 1 -t 30 -i screenshots/02-usdc.png \
  -loop 1 -t 30 -i screenshots/03-bonk.png \
  -loop 1 -t 30 -i screenshots/04-wallet.png \
  -loop 1 -t 30 -i screenshots/05-how-it-works.png \
  -filter_complex "\
[0:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,$CAP1[v0]; \
[1:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,$CAP2[v1]; \
[2:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,$CAP3[v2]; \
[3:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,$CAP4[v3]; \
[4:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,$CAP5[v4]; \
[v0][v1][v2][v3][v4]concat=n=5:v=1:a=0[out]" \
  -map "[out]" -c:v libx264 -pix_fmt yuv420p -r 25 demo.mp4
echo "Wrote demo.mp4"
ffprobe -v error -show_entries format=duration -of csv=p=0 demo.mp4
