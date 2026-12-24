// 酒馆背景：木板墙、横梁、两盏灯笼、右边的拱窗。
// 浅色模式是白天（蓝天、云、阳光里的灰尘），深色模式是夜里（月亮、星星、萤火）。
// 全部是矢量，动得很慢；不动时也是一张完整的画。

const STARS = [
  [1292, 268, 2.2, 0], [1336, 236, 1.6, 2], [1398, 262, 2.4, 4], [1446, 300, 1.5, 1],
  [1310, 330, 1.4, 3], [1372, 318, 1.8, 5], [1428, 356, 2, 2.5], [1470, 250, 1.6, 6],
  [1286, 392, 1.6, 1.5], [1354, 384, 1.3, 3.5], [1462, 410, 1.8, 0.5], [1406, 440, 1.4, 4.5],
] as const

const MOTES = [
  [1180, 620, 0], [1110, 700, 3], [1040, 560, 6], [1150, 780, 9], [1070, 640, 12], [1210, 720, 15],
] as const

function stars(): string {
  return STARS.map(
    ([x, y, r, d]) =>
      `<circle class="star" cx="${x}" cy="${y}" r="${r}" style="animation-delay:-${d}s"/>`,
  ).join('')
}

function motes(): string {
  return MOTES.map(
    ([x, y, d]) =>
      `<circle class="mote" cx="${x}" cy="${y}" r="3" style="animation-delay:-${d}s"/>`,
  ).join('')
}

function planks(): string {
  let out = ''
  for (let x = 0; x < 1600; x += 80) {
    out += `<rect class="plank${(x / 80) % 3}" x="${x}" y="0" width="80" height="1000"/>`
    out += `<rect class="seam" x="${x}" y="0" width="3" height="1000"/>`
  }

  // 木纹：固定位置的几条细线和节疤
  const grain: readonly (readonly [number, number, number])[] = [[22, 140, 260], [110, 520, 200], [190, 300, 180], [350, 620, 240], [470, 180, 220], [590, 700, 160], [690, 360, 260], [830, 560, 200], [910, 220, 180], [1010, 760, 140], [1100, 420, 200], [1270, 780, 120], [1450, 760, 140], [1560, 160, 200]]
  for (const [x, y, h] of grain) {
    out += `<path class="grain" d="M${x} ${y} C${x + 6} ${y + h / 3} ${x - 6} ${y + (2 * h) / 3} ${x} ${y + h}"/>`
  }
  out += '<ellipse class="knot" cx="530" cy="470" rx="7" ry="12"/><ellipse class="knot" cx="1066" cy="250" rx="6" ry="10"/><ellipse class="knot" cx="292" cy="760" rx="6" ry="11"/>'

  return out
}

function lute(): string {
  return (
    '<g transform="translate(130 900) rotate(-14)">' +
    '<path class="luteNeck" d="M-9 -150 H9 V-330 H-9 Z"/>' +
    '<path class="luteNeck" d="M-11 -330 L11 -330 L26 -382 L6 -388 Z"/>' +
    '<path class="lute" d="M0 -170 C52 -170 86 -110 78 -50 C70 10 -70 10 -78 -50 C-86 -110 -52 -170 0 -170 Z"/>' +
    '<circle class="luteHole" cx="0" cy="-100" r="18"/>' +
    '<rect class="luteNeck" x="-22" y="-42" width="44" height="7" rx="2"/>' +
    '<path class="luteString" d="M-5 -330 V-38 M0 -330 V-38 M5 -330 V-38"/>' +
    '</g>'
  )
}

function lantern(x: number, y: number, delay: number): string {
  return (
    `<g transform="translate(${x} ${y})">` +
    `<rect class="iron" x="-1.5" y="-${y}" width="3" height="${y - 22}"/>` +
    `<circle class="glow" cx="0" cy="40" r="120" fill="url(#lampGlow)" style="animation-delay:-${delay}s"/>` +
    `<path class="iron" d="M-22 -22 L22 -22 L28 -8 L-28 -8 Z"/>` +
    `<rect class="iron" x="-26" y="-8" width="52" height="6"/>` +
    `<rect class="flame" x="-20" y="-2" width="40" height="64" rx="4" style="animation-delay:-${delay}s"/>` +
    `<path class="iron" d="M-20 -2 H20 V62 H-20 Z M-16 2 V58 H-2 V2 Z M2 2 V58 H16 V2 Z" fill-rule="evenodd"/>` +
    `<path class="iron" d="M-28 62 H28 L20 78 H-20 Z"/>` +
    `<rect class="iron" x="-4" y="78" width="8" height="10"/>` +
    `</g>`
  )
}

function ivy(x: number, y: number, flip: number): string {
  const leaf = (dx: number, dy: number, r: number) =>
    `<path class="leaf" transform="translate(${dx} ${dy}) rotate(${r}) scale(${flip} 1)" d="M0 0 C10 -14 26 -12 30 0 C26 12 10 14 0 0 Z"/>`

  return (
    `<g class="ivy" transform="translate(${x} ${y})">` +
    `<path class="vine" d="M0 0 C20 40 -10 80 10 130 C24 170 4 200 14 240" fill="none"/>` +
    leaf(0, 10, 20) + leaf(8, 52, -30) + leaf(-4, 92, 40) + leaf(12, 136, -20) + leaf(6, 182, 30) + leaf(14, 228, -10) +
    `</g>`
  )
}

const STYLE = `
.plank0{fill:#c69467}.plank1{fill:#bd8a5c}.plank2{fill:#c99b70}
.seam{fill:#9c6a40}.beam{fill:#8f5a32}.beamEdge{fill:#74462a}
.iron{fill:#3b2a20}.stone{fill:#d9b394}.stoneLine{fill:none;stroke:#b98f70;stroke-width:3}
.sky0{stop-color:#8fc2e6}.sky1{stop-color:#e4f1f4}
.night{opacity:0}.day{opacity:1}
.sill{fill:#9a6138}.mullion{fill:#7a4a2c}
.flame{fill:#fff1c4;opacity:.75}.glow{opacity:.35}
.leaf{fill:#6f9a3c}.vine{stroke:#5b6b2c;stroke-width:3}
.ray{fill:#fff6d8;opacity:.22}.grain{fill:none;stroke:#a8794e;stroke-width:2;opacity:.6}.knot{fill:#a8794e;opacity:.55}
.lute{fill:#b06a30}.luteNeck{fill:#7a4422}.luteHole{fill:#3b2414}.luteString{stroke:#f1dfc0;stroke-width:1;fill:none;opacity:.8}.mote{fill:#fff3cf;opacity:.7}
.shelf{fill:#8f5a32}.bottleA{fill:#6aa39a}.bottleB{fill:#b9774a}.bottleC{fill:#8a6aa8}
.lamp0{stop-color:#ffd98a;stop-opacity:.9}.lamp1{stop-color:#ffb347;stop-opacity:0}
@media (prefers-color-scheme: dark){
.plank0{fill:#3a2214}.plank1{fill:#341e11}.plank2{fill:#3e2617}
.seam{fill:#24140b}.beam{fill:#4a2c18}.beamEdge{fill:#2c190d}
.iron{fill:#170d07}.stone{fill:#5a4238}.stoneLine{stroke:#3f2d25}
.sky0{stop-color:#141d45}.sky1{stop-color:#3a4f9a}
.night{opacity:1}.day{opacity:0}
.sill{fill:#4e2f1a}.mullion{fill:#2a180c}
.flame{fill:#ffd27a;opacity:1}.glow{opacity:.85}
.leaf{fill:#3f5a26}.vine{stroke:#33401c}
.ray{opacity:0}.grain{stroke:#24140b}.knot{fill:#24140b}
.lute{fill:#6a3a1a}.luteNeck{fill:#3d2210}.luteHole{fill:#140b05}.luteString{stroke:#c9b48e;opacity:.5}.mote{fill:#f6e27a;opacity:.85}
.shelf{fill:#4a2c18}.bottleA{fill:#3f6d68}.bottleB{fill:#7a4a2c}.bottleC{fill:#55406e}
}
.glow{animation:breathe 7s ease-in-out infinite}
.flame{animation:warm 9s ease-in-out infinite}
.star{fill:#fff8dc;animation:twinkle 8s ease-in-out infinite}
.mote{animation:drift 18s ease-in-out infinite}
@keyframes breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.06)}}
@keyframes warm{0%,100%{fill-opacity:1}50%{fill-opacity:.88}}
@keyframes twinkle{0%,100%{opacity:1}50%{opacity:.45}}
@keyframes drift{0%,100%{transform:translate(0,0)}50%{transform:translate(-26px,-40px)}}
.glow,.mote{transform-box:fill-box;transform-origin:center}
@media (max-aspect-ratio: 13/10){.pinL,.pinLB{transform:translate(250px,0)}.pinR{transform:translate(-240px,0)}}
@media (max-aspect-ratio: 1/1){.pinL,.pinLB{transform:translate(330px,0)}.pinR{transform:translate(-330px,0)}}
@media (max-aspect-ratio: 4/5){.pinL,.pinLB{transform:translate(470px,0)}.pinR{transform:translate(-470px,0)}.lampR{display:none}}
@media (min-aspect-ratio: 2/1){.pinL{transform:translate(0,130px)}.pinLB{transform:translate(0,-120px)}.pinR{transform:translate(0,95px)}.shelfG{display:none}}
`

export const TAVERN_SCENE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="sky0"/><stop offset="1" class="sky1"/></linearGradient>
<radialGradient id="lampGlow"><stop offset="0" class="lamp0"/><stop offset="1" class="lamp1"/></radialGradient>
<radialGradient id="moonGlow"><stop offset="0" stop-color="#fff6d0" stop-opacity=".55"/><stop offset="1" stop-color="#fff6d0" stop-opacity="0"/></radialGradient>
</defs>
<style>${STYLE}</style>
<!-- wall -->
${planks()}
<rect class="beam" x="0" y="0" width="1600" height="54"/>
<rect class="beamEdge" x="0" y="54" width="1600" height="8"/>
<rect class="beam" x="0" y="930" width="1600" height="70"/>
<rect class="beamEdge" x="0" y="922" width="1600" height="8"/>
<!-- left corner -->
<g class="pinL">
${lantern(150, 150, 0)}
<g class="shelfG">
<rect class="shelf" x="40" y="430" width="200" height="12"/>
<rect class="bottleA" x="64" y="372" width="26" height="58" rx="6"/>
<rect class="bottleB" x="104" y="388" width="30" height="42" rx="8"/>
<rect class="bottleC" x="150" y="378" width="22" height="52" rx="5"/>
<rect class="bottleA" x="186" y="394" width="28" height="36" rx="10"/>
</g>
</g>
<g class="pinLB">
${lute()}
</g>
<!-- window on the right -->
<g class="pinR">
<path class="stone" d="M1238 700 V320 A142 142 0 0 1 1522 320 V700 Z"/>
<path class="stoneLine" d="M1238 400 H1262 M1498 400 H1522 M1238 500 H1262 M1498 500 H1522 M1238 600 H1262 M1498 600 H1522"/>
<path fill="url(#sky)" d="M1262 690 V330 A118 118 0 0 1 1498 330 V690 Z"/>
<g class="day">
<circle cx="1440" cy="300" r="34" fill="#fff3c4"/>
<path fill="#ffffff" opacity=".9" d="M1290 420 a26 22 0 0 1 48 -10 a22 18 0 0 1 38 10 a18 14 0 0 1 0 28 h-86 a16 14 0 0 1 0 -28 Z"/>
<path fill="#ffffff" opacity=".8" d="M1388 520 a22 18 0 0 1 40 -8 a18 15 0 0 1 32 8 a15 12 0 0 1 0 24 h-72 a14 12 0 0 1 0 -24 Z"/>
<path fill="#7fae5a" d="M1262 690 V620 C1300 600 1340 612 1380 598 C1420 586 1460 604 1498 592 V690 Z"/>
</g>
<g class="night">
<circle cx="1440" cy="300" r="90" fill="url(#moonGlow)"/>
<circle cx="1440" cy="300" r="30" fill="#fff4cc"/>
${stars()}
<path fill="#0e1430" d="M1262 690 V600 L1290 600 L1290 560 L1304 540 L1318 560 L1318 600 L1360 600 L1360 580 L1400 580 L1400 540 L1414 520 L1428 540 L1428 600 L1498 600 V690 Z"/>
<rect x="1300" y="576" width="8" height="10" fill="#ffd27a"/>
<rect x="1410" y="556" width="8" height="10" fill="#ffd27a"/>
</g>
<path class="mullion" d="M1376 212 V690 H1384 V212 Z M1262 450 H1498 V458 H1262 Z"/>
<path class="mullion" fill-rule="evenodd" d="M1250 700 V330 A130 130 0 0 1 1510 330 V700 Z M1262 690 V330 A118 118 0 0 1 1498 330 V690 Z"/>
<rect class="sill" x="1224" y="696" width="312" height="20" rx="4"/>
<path class="ray" d="M1262 340 L1262 690 L1060 930 L640 930 Z"/>
${motes()}
${ivy(1236, 200, 1)}
${ivy(1520, 210, -1)}
<g class="lampR">${lantern(1150, 120, 3)}</g>
</g>
</svg>`
