const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q=';
const OSRM_TABLE = 'https://router.project-osrm.org/table/v1/driving/';
const OSRM_ROUTE = 'https://router.project-osrm.org/route/v1/driving/';

const map = L.map('map').setView([52.2297, 21.0122], 12);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© OpenStreetMap'
}).addTo(map);

let addresses = [];
let markers = [];
let routeLine = null;
let currentRoute = null;

const addrListEl = document.getElementById('addr-list');
const routeInfoEl = document.getElementById('route-info');

document.getElementById('add-btn').addEventListener('click', addAddressFromInput);
document.getElementById('address-input').addEventListener('keyup', (e)=>{ if(e.key==='Enter') addAddressFromInput(); });
document.getElementById('clear-btn').addEventListener('click', clearAll);
document.getElementById('route-btn').addEventListener('click', computeBestRoute);
document.getElementById('export-gpx').addEventListener('click', exportGPX);

async function addAddressFromInput(){
  const val = document.getElementById('address-input').value.trim();
  if(!val) return;
  try{
    const res = await fetch(NOMINATIM_URL + encodeURIComponent(val), {headers: { 'Accept': 'application/json' }});
    const data = await res.json();
    if(!data || data.length===0) { alert('Nie znaleziono adresu: ' + val); return; }
    const obj = { address: val, lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon) };
    addresses.push(obj);
    document.getElementById('address-input').value = '';
    renderList();
    fitMarkers();
  }catch(err){ console.error(err); alert('Błąd geokodowania'); }
}

function renderList(){
  markers.forEach(m=>map.removeLayer(m));
  markers = [];
  addrListEl.innerHTML = '';
  addresses.forEach((a, idx)=>{
    const li = document.createElement('li');
    li.innerHTML = `<span class="marker-label">${idx+1}.</span> ${escapeHtml(a.address)}`;
    const del = document.createElement('button');
    del.textContent='Usuń';
    del.className='btn';
    del.style.marginLeft='8px';
    del.onclick = ()=>{ addresses.splice(idx,1); renderList(); if(routeLine) { map.removeLayer(routeLine); routeLine=null; routeInfoEl.textContent='Brak wyznaczonej trasy.';} };
    li.appendChild(del);
    addrListEl.appendChild(li);

    const marker = L.marker([a.lat,a.lon]).addTo(map).bindPopup(`${idx+1}. ${escapeHtml(a.address)}`);
    marker.bindTooltip(String(idx+1), {permanent:true, direction:'top'}).openTooltip();
    markers.push(marker);
  });
}

function fitMarkers(){
  if(markers.length===0) return;
  const g = new L.featureGroup(markers);
  map.fitBounds(g.getBounds().pad(0.2));
}

function clearAll(){
  addresses = [];
  markers.forEach(m=>map.removeLayer(m)); markers = [];
  if(routeLine) { map.removeLayer(routeLine); routeLine=null; }
  addrListEl.innerHTML='';
  routeInfoEl.textContent='Brak wyznaczonej trasy.';
  currentRoute = null;
}

function escapeHtml(str){ return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function nearestNeighbour(distMatrix, start=0){
  const n = distMatrix.length;
  const visited = Array(n).fill(false);
  const tour = [start]; visited[start]=true;
  for(let k=1;k<n;k++){
    const last = tour[tour.length-1];
    let next = -1; let best = Infinity;
    for(let i=0;i<n;i++) if(!visited[i] && distMatrix[last][i] < best){ best = distMatrix[last][i]; next=i; }
    if(next===-1) break;
    tour.push(next); visited[next]=true;
  }
  return tour;
}

function twoOptSwap(tour, i, k){
  const newTour = tour.slice(0,i).concat(tour.slice(i,k+1).reverse()).concat(tour.slice(k+1));
  return newTour;
}

function tourLength(tour, distMatrix){
  let s=0; for(let i=0;i<tour.length-1;i++) s+=distMatrix[tour[i]][tour[i+1]]; return s;
}

function twoOpt(tour, distMatrix){
  const n = tour.length;
  let improved = true;
  while(improved){
    improved = false;
    for(let i=1;i<n-2;i++){
      for(let k=i+1;k<n-1;k++){
        const newTour = twoOptSwap(tour,i,k);
        if(tourLength(newTour,distMatrix) + 1e-6 < tourLength(tour,distMatrix)){
          tour = newTour; improved = true; break;
        }
      }
      if(improved) break;
    }
  }
  return tour;
}

async function fetchDistanceMatrix(coords){
  const coordStr = coords.map(c=>`${c.lon},${c.lat}`).join(';');
  const url = OSRM_TABLE + coordStr + '?annotations=distance';
  const res = await fetch(url);
  if(!res.ok) throw new Error('Błąd OSRM table');
  const data = await res.json();
  return data.distances;
}

async function fetchRouteGeoJSON(coordsOrder){
  const coordStr = coordsOrder.map(c=>`${c.lon},${c.lat}`).join(';');
  const url = OSRM_ROUTE + coordStr + '?overview=full&geometries=geojson';
  const res = await fetch(url);
  if(!res.ok) throw new Error('Błąd OSRM route');
  const data = await res.json();
  return data.routes[0];
}

async function computeBestRoute(){
  if(addresses.length < 2){ alert('Dodaj co najmniej 2 adresy.'); return; }
  let startAtCurrent = document.getElementById('start-at-current').checked;
  let coords = addresses.map(a=>({lat:a.lat, lon:a.lon}));

  if(startAtCurrent){
    try{
      const pos = await getCurrentPosition();
      coords.unshift({lat: pos.coords.latitude, lon: pos.coords.longitude});
      const curMarker = L.circleMarker([pos.coords.latitude,pos.coords.longitude], {radius:8}).addTo(map).bindPopup('Start (Twoja lokalizacja)');
      markers.unshift(curMarker);
    }catch(err){ alert('Nie udało się pobrać lokalizacji: ' + err.message); }
  }

  routeInfoEl.textContent = 'Pobieranie macierzy odległości...';
  try{
    const distMatrix = await fetchDistanceMatrix(coords);
    let tour = nearestNeighbour(distMatrix, 0);
    tour = twoOpt(tour, distMatrix);
    const ordered = tour.map(i=>coords[i]);

    routeInfoEl.textContent = 'Pobieranie szczegółów trasy...';
    const route = await fetchRouteGeoJSON(ordered);

    if(routeLine) map.removeLayer(routeLine);
    routeLine = L.geoJSON(route.geometry, {weight:5}).addTo(map);

    markers.forEach(m=>map.removeLayer(m)); markers = [];
    addrListEl.innerHTML = '';

for(let i=0;i<ordered.length;i++){
  const c = ordered[i];
  const label = (i+1) + (startAtCurrent && i===0 ? ' (start)' : '');
  const li = document.createElement('li');

  if (startAtCurrent && i === 0) {
    li.innerHTML = `<strong>${label}</strong> Twoja lokalizacja (${c.lat.toFixed(5)}, ${c.lon.toFixed(5)})`;
  } else {
    // znajdź oryginalny adres z listy
    const origIndex = tour[i] - (startAtCurrent ? 1 : 0);
    const addrText = addresses[origIndex] ? addresses[origIndex].address : 'adres';
    li.innerHTML = `<strong>${label}</strong> ${escapeHtml(addrText)} <div class=\"small\">(${c.lat.toFixed(5)}, ${c.lon.toFixed(5)})</div>`;
  }

  addrListEl.appendChild(li);

  const m = L.marker([c.lat,c.lon]).addTo(map).bindPopup(label);
  m.bindTooltip(String(i+1), {permanent:true, direction:'top'}).openTooltip();
  markers.push(m);
}


    fitMarkers();

    const distanceMeters = route.distance || route.legs?.reduce((s,l)=>s+(l.distance||0),0);
    const distanceKm = (distanceMeters/1000).toFixed(2);
    routeInfoEl.textContent = `Trasa gotowa — długość: ${distanceKm} km (${distanceMeters.toFixed(0)} m). Liczba punktów: ${ordered.length}.`;
    currentRoute = ordered;

  }catch(err){ console.error(err); alert('Błąd podczas wyznaczania trasy: ' + err.message); routeInfoEl.textContent = 'Błąd wyznaczania trasy.'; }
}

function getCurrentPosition(){
  return new Promise((resolve,reject)=>{
    if(!navigator.geolocation) return reject(new Error('Geolokacja niedostępna')); 
    navigator.geolocation.getCurrentPosition(resolve, reject, {timeout:10000});
  });
}

function exportGPX(){
  if(!currentRoute){ alert('Brak wyznaczonej trasy do eksportu'); return; }

  const gpxHeader = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n<gpx version="1.1" creator="ListonoszPlanner" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>Trasa listonosza</name><trkseg>`;
  const gpxPoints = currentRoute.map(c=>`<trkpt lat="${c.lat}" lon="${c.lon}"></trkpt>`).join('\n');
  const gpxFooter = `</trkseg></trk></gpx>`;
  const gpx = gpxHeader + gpxPoints + gpxFooter;

  const blob = new Blob([gpx], {type: 'application/gpx+xml'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'trasa.gpx';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}