/**
 * RADAR MÉTÉO DIRECT - MAPLIBRE GL JS APPLICATION
 * Visualisation haute performance et responsive des précipitations
 */

(function () {
  'use strict';

  // --- CONFIGURATION GLOBAL ---
  const RADAR_BASE_URL = 'https://radar-images.19374629.xyz/';
  // Fallback radar bounds
  const RADAR_BOUNDS = [
    [-5.50, 51.50], // haut-gauche [lon, lat]
    [ 9.80, 51.50], // haut-droite
    [ 9.80, 41.30], // bas-droite
    [-5.50, 41.30]  // bas-gauche
  ];

  const FRAME_COUNT = 20; // 20 trames (5h de recul à raison d'une image toutes les 15 min)
  const FRAME_STEP_MINUTES = 15; // Intervalle de publication du serveur
  const MAX_CANDIDATE_ATTEMPTS = FRAME_COUNT + 2; // Marge si le créneau le plus récent n'est pas encore publié
  const IMAGE_LOAD_TIMEOUT_MS = 10000; // Timeout par image pour ne pas bloquer le chargement séquentiel
  const FRAME_INTERVAL_MS = 1000; // 1 seconde par trame par défaut

  // MapLibre Base Style avec calques sombre et clair combinés
  const MAP_STYLE = {
    version: 8,
    sources: {
      'carto-dark': {
        type: 'raster',
        tiles: ['/api/tiles/dark_all/{z}/{x}/{y}@2x.png'],
        tileSize: 256,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/attributions">CARTO</a>'
      },
      'carto-light': {
        type: 'raster',
        tiles: ['/api/tiles/light_all/{z}/{x}/{y}@2x.png'],
        tileSize: 256,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/attributions">CARTO</a>'
      }
    },
    layers: [
      {
        id: 'carto-dark-layer',
        type: 'raster',
        source: 'carto-dark',
        minzoom: 0,
        maxzoom: 20,
        layout: { visibility: 'visible' }
      },
      {
        id: 'carto-light-layer',
        type: 'raster',
        source: 'carto-light',
        minzoom: 0,
        maxzoom: 20,
        layout: { visibility: 'none' }
      }
    ]
  };

  // --- STATE ---
  let map = null;
  let frames = [];
  let currentIndex = 0;
  let isPlaying = false;
  let playTimer = null;
  let playbackSpeed = 1;
  let currentTheme = 'dark';
  let isMapLoaded = false;
  let currentLoadId = 0;

  // --- DOM ELEMENTS ---
  const elTimelineSlider = document.getElementById('timelineSlider');
  const elSliderActiveWrapper = document.getElementById('sliderActiveWrapper');
  const elLoadProgress = document.getElementById('loadProgress');
  const elPlayBtn = document.getElementById('playBtn');
  const elPlayIcon = document.getElementById('playIcon');
  const elPauseIcon = document.getElementById('pauseIcon');
  const elPrevBtn = document.getElementById('prevBtn');
  const elNextBtn = document.getElementById('nextBtn');
  const elRefreshBtn = document.getElementById('refreshBtn');
  const elTimeClock = document.getElementById('timeClock');
  const elTimeRelative = document.getElementById('timeRelative');
  const elLoadingOverlay = document.getElementById('loadingOverlay');
  const elLoadingStatus = document.getElementById('loadingStatusText');
  const elThemeToggleBtn = document.getElementById('themeToggleBtn');
  const elLocateBtn = document.getElementById('locateBtn');
  const elLegendPanel = document.getElementById('legendPanel');
  const elLegendToggleBtn = document.getElementById('legendToggleBtn');
  const speedButtons = document.querySelectorAll('.speed-btn');

  // --- INITIALIZATION ---
  window.addEventListener('DOMContentLoaded', () => {
    initMap();
    initEventListeners();
    loadRadarData();
  });

  // --- MAPLIBRE SETUP ---
  function initMap() {
    map = new maplibregl.Map({
      container: 'map',
      style: MAP_STYLE,
      center: [2.2137, 46.5276], // Centre de la France
      zoom: 5.5,
      minZoom: 3,
      maxZoom: 14,
      pitch: 0,
      minPitch: 0,
      maxPitch: 0,
      bearing: 0,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      attributionControl: false
    });

    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

    map.on('load', () => {
      isMapLoaded = true;
      setupRadarLayer();
      setupRadarBoundsBox();
      checkInitComplete();
    });
  }

  function updateLoadingStatus(msg) {
    if (elLoadingStatus) {
      elLoadingStatus.textContent = msg;
    }
  }

  function setupRadarLayer() {
    if (!map.getSource('radar-source')) {
      // PNG 1x1 transparent valide pour le décodeur WebGL de MapLibre GL JS
      const transparentPNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
      
      map.addSource('radar-source', {
        type: 'image',
        url: transparentPNG,
        coordinates: RADAR_BOUNDS
      });

      map.addLayer({
        id: 'radar-layer',
        type: 'raster',
        source: 'radar-source',
        paint: {
          'raster-opacity': 0.8,
          'raster-resampling': 'nearest' // Garde le rendu pixelisé ultra-net des données radar
        }
      });
    }
  }

  function setupRadarBoundsBox() {
    const west = RADAR_BOUNDS[0][0];
    const north = RADAR_BOUNDS[0][1];
    const east = RADAR_BOUNDS[1][0];
    const south = RADAR_BOUNDS[2][1];

    const holeRing = [
      [west, north],
      [west, south],
      [east, south],
      [east, north],
      [west, north]
    ];

    const boxRing = [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
      [west, north]
    ];

    // 1. Masque d'assombrissement hors-zone (Monde entier - Rectangle dynamique)
    if (map.getSource('radar-outside-mask')) {
      map.getSource('radar-outside-mask').setData({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [[-180, 90], [180, 90], [180, -90], [-180, -90], [-180, 90]],
            holeRing
          ]
        }
      });
    } else {
      map.addSource('radar-outside-mask', {
        type: 'geojson',
        data: {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [[-180, 90], [180, 90], [180, -90], [-180, -90], [-180, 90]],
              holeRing
            ]
          }
        }
      });

      map.addLayer({
        id: 'radar-outside-mask-layer',
        type: 'fill',
        source: 'radar-outside-mask',
        paint: {
          'fill-color': '#030712',
          'fill-opacity': 0.439 // 140/255 * 0.8 raster-opacity = 0.439 pour une couleur 100% identique
        }
      });
    }

    // 2. Contour en pointillés dynamiques pour délimiter nettement la zone
    if (map.getSource('radar-bounds-box')) {
      map.getSource('radar-bounds-box').setData({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [boxRing]
        }
      });
    } else {
      map.addSource('radar-bounds-box', {
        type: 'geojson',
        data: {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [boxRing]
          }
        }
      });

      map.addLayer({
        id: 'radar-bounds-line',
        type: 'line',
        source: 'radar-bounds-box',
        paint: {
          'line-color': '#38bdf8',
          'line-width': 2,
          'line-dasharray': [4, 4],
          'line-opacity': 0.9
        }
      });
    }
  }

  // --- RADAR DATA LOADING & PRELOADING ---
  async function fetchMetadataBounds() {
    try {
      const res = await fetch(RADAR_BASE_URL + 'metadata.bin');
      if (res.ok) {
        const buffer = await res.arrayBuffer();
        if (buffer.byteLength >= 32) {
          const view = new DataView(buffer);
          const north = view.getFloat64(0, true);  // Little-Endian double
          const south = view.getFloat64(8, true);
          const west  = view.getFloat64(16, true);
          const east  = view.getFloat64(24, true);

          RADAR_BOUNDS[0] = [west, north];
          RADAR_BOUNDS[1] = [east, north];
          RADAR_BOUNDS[2] = [east, south];
          RADAR_BOUNDS[3] = [west, south];
          return true;
        }
      }
    } catch (err) {
      console.warn('Metadata bin fallback aux limites par défaut:', err);
    }
    return false;
  }

  async function loadRadarData() {
    const loadId = ++currentLoadId;
    frames = [];
    currentIndex = 0;
    if (elRefreshBtn) elRefreshBtn.classList.add('loading');
    updateTimelineUI(true);
    updateLoadingStatus('Recherche de la dernière image radar...');

    // Récupération dynamique des limites binaire du serveur
    await fetchMetadataBounds();
    if (loadId !== currentLoadId) return;

    if (isMapLoaded) {
      setupRadarBoundsBox();
    }

    // Génération des candidats (du plus récent au plus ancien, toutes les 15 min)
    const candidateFiles = getRadarFileCandidates(MAX_CANDIDATE_ATTEMPTS);

    // Téléchargement séquentiel du plus récent vers le plus ancien
    for (const file of candidateFiles) {
      if (loadId !== currentLoadId) return;
      if (frames.length >= FRAME_COUNT) break;

      if (frames.length === 0) {
        updateLoadingStatus(`Chargement de l'image radar (${file.timeStr})...`);
      }

      const isValid = await testAndPreloadImage(file.url);
      if (loadId !== currentLoadId) return;

      if (isValid) {
        if (frames.length === 0) {
          // Première image (la plus récente) : affichage immédiat
          frames.push(file);
          currentIndex = 0;
          updateTimelineUI(true);
          displayFrame(0);
          checkInitComplete();
        } else {
          // Images suivantes (plus anciennes) : ajout au début pour conserver l'ordre chronologique
          frames.unshift(file);
          currentIndex += 1; // Maintient l'utilisateur sur la même trame sans saut visuel
          updateTimelineUI(true);
        }
      }
    }

    if (loadId !== currentLoadId) return;
    if (elRefreshBtn) elRefreshBtn.classList.remove('loading');

    if (frames.length > 0) {
      updateTimelineUI(false);
      checkInitComplete();
    } else {
      updateTimelineUI(false);
      updateLoadingStatus('Erreur : Aucune donnée radar disponible pour le moment.');
      setTimeout(() => {
        if (loadId === currentLoadId) {
          elLoadingOverlay.classList.add('hidden');
        }
      }, 2000);
    }
  }

  function checkInitComplete() {
    if (isMapLoaded && frames.length > 0) {
      displayFrame(currentIndex);
      elLoadingOverlay.classList.add('hidden');
    }
  }

  /**
   * Calcul des URLs candidates (tranches de 15 minutes UTC, retournées du plus récent au plus ancien)
   */
  function getRadarFileCandidates(count = MAX_CANDIDATE_ATTEMPTS) {
    const candidates = [];
    const now = new Date();

    // Arrondi à la tranche de 15 minutes UTC inférieure
    const time = new Date(now.getTime());
    const minutes = Math.floor(time.getUTCMinutes() / FRAME_STEP_MINUTES) * FRAME_STEP_MINUTES;
    time.setUTCMinutes(minutes, 0, 0);

    for (let i = 0; i < count; i++) {
      const frameTime = new Date(time.getTime() - i * FRAME_STEP_MINUTES * 60 * 1000);

      const year = frameTime.getUTCFullYear();
      const month = String(frameTime.getUTCMonth() + 1).padStart(2, '0');
      const day = String(frameTime.getUTCDate()).padStart(2, '0');
      const hours = String(frameTime.getUTCHours()).padStart(2, '0');
      const mins = String(frameTime.getUTCMinutes()).padStart(2, '0');

      const filename = `radar_${year}${month}${day}${hours}${mins}00.webp`;
      const url = RADAR_BASE_URL + filename;

      // Calcul heure locale pour affichage UI
      const localHours = String(frameTime.getHours()).padStart(2, '0');
      const localMins = String(frameTime.getMinutes()).padStart(2, '0');
      const timeStr = `${localHours}:${localMins}`;

      // Temps relatif formaté en minutes / heures
      const diffMins = Math.round((now.getTime() - frameTime.getTime()) / (60 * 1000));
      let relativeStr;
      if (diffMins <= 0) {
        relativeStr = "À l'instant";
      } else if (diffMins < 60) {
        relativeStr = `Il y a ${diffMins} min`;
      } else {
        const h = Math.floor(diffMins / 60);
        const m = diffMins % 60;
        relativeStr = m === 0 ? `Il y a ${h}h` : `Il y a ${h}h${String(m).padStart(2, '0')}`;
      }

      candidates.push({
        url,
        timestamp: frameTime.getTime(),
        timeStr,
        relativeStr
      });
    }

    return candidates; // Du plus récent au plus ancien pour téléchargement séquentiel
  }

  function testAndPreloadImage(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      let settled = false;

      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        if (!ok) img.src = '';
        resolve(ok);
      };

      const timer = setTimeout(() => finish(false), IMAGE_LOAD_TIMEOUT_MS);
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = url;
    });
  }

  // --- DISPLAY & ANIMATION ---
  function displayFrame(index) {
    if (!frames || frames.length === 0 || !frames[index]) return;

    const frame = frames[index];

    // Mise à jour de l'image de calque MapLibre
    if (map && isMapLoaded && map.getSource('radar-source')) {
      try {
        const source = map.getSource('radar-source');
        source.updateImage({
          url: frame.url,
          coordinates: RADAR_BOUNDS
        });
      } catch (err) {
        console.warn('Radar image update deferred:', err);
      }
    }

    // Mise à jour de l'UI
    if (elTimeClock) elTimeClock.textContent = frame.timeStr;
    if (elTimeRelative) elTimeRelative.textContent = frame.relativeStr;
    if (elTimelineSlider) elTimelineSlider.value = index;
    updateActiveTick();
  }

  function play() {
    if (isPlaying || frames.length === 0) return;
    isPlaying = true;
    elPlayIcon.classList.add('hidden');
    elPauseIcon.classList.remove('hidden');

    const stepDuration = FRAME_INTERVAL_MS / playbackSpeed;
    playTimer = setInterval(() => {
      if (frames.length === 0) return;
      currentIndex = (currentIndex + 1) % frames.length;
      displayFrame(currentIndex);
    }, stepDuration);
  }

  function pause() {
    if (!isPlaying) return;
    isPlaying = false;
    elPlayIcon.classList.remove('hidden');
    elPauseIcon.classList.add('hidden');
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
    }
  }

  function togglePlay() {
    if (isPlaying) pause();
    else play();
  }

  // --- UI EVENT LISTENERS ---
  function initEventListeners() {
    elPlayBtn.addEventListener('click', togglePlay);

    elPrevBtn.addEventListener('click', () => {
      if (frames.length === 0) return;
      pause();
      currentIndex = (currentIndex - 1 + frames.length) % frames.length;
      displayFrame(currentIndex);
    });

    elNextBtn.addEventListener('click', () => {
      if (frames.length === 0) return;
      pause();
      currentIndex = (currentIndex + 1) % frames.length;
      displayFrame(currentIndex);
    });

    elTimelineSlider.addEventListener('input', (e) => {
      pause();
      currentIndex = parseInt(e.target.value, 10);
      displayFrame(currentIndex);
    });

    elRefreshBtn.addEventListener('click', () => {
      pause();
      elLoadingOverlay.classList.remove('hidden');
      loadRadarData();
    });

    // Speed Selector Buttons
    speedButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        speedButtons.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        playbackSpeed = parseFloat(btn.dataset.speed);
        if (isPlaying) {
          pause();
          play();
        }
      });
    });

    // Theme Toggle (Dark / Light)
    elThemeToggleBtn.addEventListener('click', () => {
      currentTheme = currentTheme === 'dark' ? 'light' : 'dark';
      document.body.classList.toggle('light-theme', currentTheme === 'light');
      
      if (map && isMapLoaded) {
        const isDark = currentTheme === 'dark';
        map.setLayoutProperty('carto-dark-layer', 'visibility', isDark ? 'visible' : 'none');
        map.setLayoutProperty('carto-light-layer', 'visibility', isDark ? 'none' : 'visible');

        // Le masque extérieur conserve la même couleur #030712 et l'opacité 0.439 que l'image du serveur
        if (map.getLayer('radar-outside-mask-layer')) {
          map.setPaintProperty('radar-outside-mask-layer', 'fill-color', '#030712');
          map.setPaintProperty('radar-outside-mask-layer', 'fill-opacity', 0.439);
        }
      }
    });

    // Legend Toggle Collapsible
    elLegendToggleBtn.addEventListener('click', () => {
      elLegendPanel.classList.toggle('collapsed');
    });

    // Geolocate User
    elLocateBtn.addEventListener('click', () => {
      if ('geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const { longitude, latitude } = pos.coords;
            map.flyTo({ center: [longitude, latitude], zoom: 8 });

            new maplibregl.Marker({ color: '#38bdf8' })
              .setLngLat([longitude, latitude])
              .addTo(map);
          },
          (err) => {
            alert('Impossible de récupérer votre position : ' + err.message);
          }
        );
      } else {
        alert('La géolocalisation n’est pas supportée par votre navigateur.');
      }
    });
  }

  function updateTimelineUI(isLoading) {
    const count = frames.length;

    if (elTimelineSlider) {
      // Définir max avant value pour éviter le bridage par la valeur max précédente
      elTimelineSlider.max = Math.max(0, count - 1);
      elTimelineSlider.value = currentIndex;
    }

    if (elSliderActiveWrapper) {
      if (isLoading) {
        if (count <= 1) {
          elSliderActiveWrapper.style.width = '20px';
        } else {
          const ratio = Math.min(1, (count - 1) / (FRAME_COUNT - 1));
          elSliderActiveWrapper.style.width = `calc(20px + ${ratio} * (100% - 20px))`;
        }
      } else {
        elSliderActiveWrapper.style.width = count > 1 ? '100%' : '20px';
      }
    }

    if (elLoadProgress) {
      if (isLoading && count > 0 && count < FRAME_COUNT) {
        elLoadProgress.textContent = `${count}/${FRAME_COUNT}`;
        elLoadProgress.classList.remove('hidden');
      } else {
        elLoadProgress.classList.add('hidden');
      }
    }

    renderSliderTicks();
  }

  function renderSliderTicks() {
    const ticksContainer = document.getElementById('sliderTicks');
    if (!ticksContainer) return;
    ticksContainer.innerHTML = '';
    ticksContainer.classList.toggle('single-tick', frames.length <= 1);

    frames.forEach((f, idx) => {
      const dot = document.createElement('div');
      dot.className = idx === currentIndex ? 'tick-dot active' : 'tick-dot';
      ticksContainer.appendChild(dot);
    });
  }

  function updateActiveTick() {
    const ticksContainer = document.getElementById('sliderTicks');
    if (!ticksContainer) return;
    const dots = ticksContainer.children;
    for (let i = 0; i < dots.length; i++) {
      dots[i].classList.toggle('active', i === currentIndex);
    }
  }

})();
