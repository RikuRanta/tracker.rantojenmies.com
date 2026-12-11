<?php

require_once('config.php');
require_once('php/General.php');

function base64url_encode($data) {
	return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
}

function create_tracker_api_token($imei, $authenticated) {
	$secret = getenv('TRACKER_SHARED_SECRET');
	if ($secret === false || trim($secret) === '') {
		throw new Exception('Missing TRACKER_SHARED_SECRET for API token signing.');
	}

	$iat = time();
	$payload = [
		'imei' => (string)$imei,
		'authenticated' => (bool)$authenticated,
		'iat' => $iat,
		'exp' => $iat + 3600,
	];
	$payloadEncoded = base64url_encode(json_encode($payload));
	$signature = hash_hmac('sha256', $payloadEncoded, $secret, true);
	$signatureEncoded = base64url_encode($signature);

	return $payloadEncoded.'.'.$signatureEncoded;
}
	
$site_baseUrl = url();	
$tracker_apiUrl = 'https://tracker.rantojenmies.com';
$tracker_apiToken = create_tracker_api_token($config_imei, $kirjautunut);
$appJsVersion = @filemtime(__DIR__.'/merikortti/app.js');
if (!$appJsVersion) {
	$appJsVersion = time();
}

/* Defaultit */
$toiminnot = array(
	'apiUrl'=>$tracker_apiUrl.'/init', 
	'callback'=>'initLog', 
	'livePosition'=>'false',
	'activePath'=>'',
	'activePlace'=>'',
	'activeEvent'=>'',
	'siteFolder'=>$config_siteFolder
	);
	
if (isset($_GET['request'])) {
	
	$request = strtolower(rtrim(_cleanInputs($_GET['request']), '/'));
	$args = explode('/', $request);
		
	switch ($args[0]) {
		
		case 'sijainti-nyt':
			$toiminnot['livePosition'] = 'true';
			$toiminnot['callback'] = 'initLivePosition';
			break;
		
		case 'satamat':
			$toiminnot['activePlace'] = isset($args[1]) && $args[1] != '' ? $args[1] : '';
			$toiminnot['callback'] = 'initPlaces';
			break;

		case 'tapahtumat':
			$toiminnot['activeEvent'] = str_replace('tapahtumat/', '', $request);
			$toiminnot['callback'] = 'initEvents';
			break;
	
		default:
			$toiminnot['activePath'] = $request;
			break;
	}
	
}

$input_places_desc = '';
$input_places_name = '';
$button_places_kml = '';
$input_track_enginehours = '';
$button_group_kml = '';
$button_track_editmode = '';
$buttons_track_edit_savecancel = '';
$button_kml_regen_all = '';
$button_group_create = '';
$button_event_create = '';
$tracker_api_PostUrl = $tracker_apiUrl.'/init';

if ($kirjautunut) {
	
	$input_places_desc = '<button id="places-desc-edit" class="loki-btn loki-inline-edit-trigger" type="button">Muokkaa kuvausta</button><textarea id="places-desc-input" class="loki-field-input" style="display:none;" placeholder="Kohteen kuvaus" aria-label="Kohteen kuvaus"></textarea><button id="places-desc-cancel" class="loki-btn loki-inline-edit-action loki-btn--danger" style="display:none;" type="button">Peruuta</button><button id="places-desc-save" class="loki-btn loki-inline-edit-action loki-btn--primary" style="display:none;" type="button">Tallenna</button>';

	$input_places_name = '<button id="places-name-edit" class="loki-btn loki-inline-edit-trigger" style="display:none;" type="button">Muokkaa nimeä</button><input type="text" class="loki-field-input" style="display:none;" id="places-name-input" value="" placeholder="Kohteen nimi" aria-label="Kohteen nimi" /><button id="places-name-cancel" class="loki-btn loki-inline-edit-action loki-btn--danger" style="display:none;" type="button">Peruuta</button><button id="places-name-save" class="loki-btn loki-inline-edit-action loki-btn--primary" style="display:none;" type="button">Tallenna</button>';

	$button_places_kml = '<button id="places-summarykml-regen" class="loki-btn">Generoi kaikki satamat uudelleen</button>';

	$input_track_enginehours = '<button id="track-enginehours-edit" class="loki-btn loki-inline-edit-trigger" type="button">Muokkaa</button><input type="text" inputmode="decimal" class="loki-field-input" style="display:none;" id="track-enginehours-input" value="" placeholder="K&auml;ytt&ouml;tuntimittarin lukema" aria-label="Käyttötuntimittarin lukema" /><button id="track-enginehours-cancel" class="loki-btn loki-inline-edit-action loki-btn--danger" style="display:none;" type="button">Peruuta</button><button id="track-enginehours-save" class="loki-btn loki-inline-edit-action loki-btn--primary" style="display:none;" type="button">Tallenna</button>';

	$button_group_kml = '<button id="track-groupkml-regen" class="loki-btn">Generoi reitti uudelleen</button>';
	$button_kml_regen_all = '<button id="track-kml-regen-all" class="loki-btn" type="button">Päivitä kaikkien matkojen KML</button>';
	$button_track_editmode = '<button id="track-editmode-toggle" class="loki-btn">Aloita muokkaus</button>';
	$buttons_track_edit_savecancel = '<button id="track-edit-save" class="loki-btn loki-btn--primary" style="display:none;">Tallenna muutokset</button><button id="track-edit-cancel" class="loki-btn loki-btn--danger" style="display:none;">Peruuta muutokset</button>';

	$button_group_create = '<button id="track-group-create-open" class="loki-btn" type="button" disabled="disabled">Luo koontimatka</button>
	<div id="track-group-create-form" class="track-group-create-form" style="display:none;">
		<div class="track-group-create-title">Koontimatkan luonti</div>
		<label for="track-group-name">Nimi</label>
		<input id="track-group-name" type="text" maxlength="100" placeholder="Esim. Kesäloma 2026" />
		<label for="track-group-start">Alkaa reitistä</label>
		<select id="track-group-start"></select>
		<label for="track-group-end">Päättyy reittiin</label>
		<select id="track-group-end"></select>
		<p class="track-group-create-help">Kaikki näkyvät matkat tältä aikaväliltä sisällytetään.</p>
		<div class="track-group-create-actions">
			<button id="track-group-create-submit" class="loki-btn loki-btn--primary" type="button">Luo</button>
			<button id="track-group-create-cancel" class="loki-btn loki-btn--danger" type="button">Peruuta</button>
		</div>
	</div>';

	$button_event_create = '<li class="c-menu__item events"><button id="event-create-open" class="loki-btn" type="button">Lis&auml;&auml; tapahtuma</button>
	<button id="event-edit-open" class="loki-btn" type="button" style="display:none;">Muokkaa tapahtumaa</button>
	<div id="event-create-form" class="track-group-create-form" style="display:none;">
		<div id="event-create-title" class="track-group-create-title">Uusi tapahtuma</div>
		<label for="event-create-type">Tyyppi</label>
		<select id="event-create-type">
			<option value="Fuel">Polttoaine</option>
			<option value="Gas">Kaasu</option>
			<option value="Other">Muu</option>
		</select>
		<label for="event-create-timestamp">Ajankohta</label>
		<input id="event-create-timestamp" type="datetime-local" />
		<label for="event-create-info">Otsikko</label>
		<input id="event-create-info" type="text" maxlength="100" />
		<label for="event-create-description">Kuvaus</label>
		<textarea id="event-create-description" maxlength="255"></textarea>
		<label for="event-create-amount">Määrä (valinnainen)</label>
		<input id="event-create-amount" type="text" inputmode="decimal" />
		<label for="event-create-price">Hinta euroina (valinnainen)</label>
		<input id="event-create-price" type="text" inputmode="decimal" />
		<div id="event-create-enginehours-group">
			<label for="event-create-enginehours">Moottoritunnit (valinnainen)</label>
			<input id="event-create-enginehours" type="text" inputmode="decimal" />
		</div>
		<p id="event-create-location-status" class="track-group-create-help">Tapahtuman sijaintia ei ole vielä valittu.</p>
		<button id="event-create-location" class="loki-btn" type="button">Valitse sijainti kartalta</button>
		<div id="event-create-error" class="event-create-error" role="alert" style="display:none;"></div>
		<div class="track-group-create-actions">
			<button id="event-create-submit" class="loki-btn loki-btn--primary" type="button">Tallenna</button>
			<button id="event-create-cancel" class="loki-btn loki-btn--danger" type="button">Peruuta</button>
		</div>
	</div></li>';

	$tracker_api_PostUrl = '';
}

$output = '<!DOCTYPE html>
<html>
<head>';

/* Ei Google Analytics -seurantaa kirjautuneille */
if (!$kirjautunut) {

	$output .= '<!-- Matomo Tag Manager -->
	<script>
	  var _mtm = window._mtm = window._mtm || [];
	  _mtm.push({\'mtm.startTime\': (new Date().getTime()), \'event\': \'mtm.Start\'});
	  (function() {
		var d=document, g=d.createElement(\'script\'), s=d.getElementsByTagName(\'script\')[0];
		g.async=true; g.src=\'https://www.rantojenmies.com/wp-content/plugins/matomo/app/../../../uploads/matomo/container_Y4e267KL.js\'; s.parentNode.insertBefore(g,s);
	  })();
	</script>
	<!-- End Matomo Tag Manager -->';	
}

$output .= '<meta http-equiv="Content-Type" content="text/html; charset=utf-8" />
<meta content="authenticity_token" name="csrf-param" />
<title>'.$config_siteName.'</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/ol@v10.6.1/ol.css" >
<link href="https://fonts.googleapis.com/css?family=Lato&subset=latin,latin-ext" rel="stylesheet" type="text/css">
<link rel="stylesheet" href="'.$site_baseUrl.'/styles/styles.css" type="text/css">
<link rel="stylesheet" href="'.$site_baseUrl.'/styles/menu.css" type="text/css">
<link rel="stylesheet" href="'.$site_baseUrl.'/styles/stats.css" type="text/css">
<script type="text/javascript" src="'.$site_baseUrl.'/js/jquery.js"></script>
<script type="text/javascript" src="'.$site_baseUrl.'/js/jquery-dateFormat.min.js"></script>
<script type="text/javascript" src="'.$site_baseUrl.'/js/menu.js"></script>
<script type="text/javascript" src="'.$site_baseUrl.'/js/onReady.js"></script>
<script type="text/javascript" src="'.$site_baseUrl.'/js/cors.js"></script>
<meta name="viewport" content="width=device-width, initial-scale=1" />
</head>

<body>

<div id="o-wrapper" class="o-wrapper">
   <div id="map"></div>
   <button id="c-button--slide-left" class="c-button c-menu--open" type="button" aria-label="Sulje sivupalkki" aria-expanded="true"></button>
   <div class="track-map-controls" role="group" aria-label="Reitin esitystapa">
     <button id="track-route-normal" type="button" aria-pressed="true">Reittiviiva</button>
     <button id="track-route-speed" type="button" aria-pressed="false" aria-disabled="true" disabled>Nopeusvärit</button>
   </div>
   <div id="track-speed-legend" class="track-speed-legend" aria-label="Nopeusluokkien selite" hidden>
     <span><i style="--speed-color:#080808"></i>0–3 kn</span>
     <span><i style="--speed-color:#1428D4"></i>3–4 kn</span>
     <span><i style="--speed-color:#0066FF"></i>4–5 kn</span>
     <span><i style="--speed-color:#00BFFF"></i>5–6 kn</span>
     <span><i style="--speed-color:#FF00FF"></i>6–7 kn</span>
     <span><i style="--speed-color:#FF0055"></i>7+ kn</span>
     <span><i class="unknown"></i>Ei nopeustietoa</span>
   </div>
   <div id="track-map-tooltip" role="status" hidden></div>
   <section id="track-speed-panel" class="track-speed-panel" aria-label="Nopeusprofiili">
     <div class="track-speed-panel-head">
       <button id="track-speed-panel-toggle" type="button" aria-expanded="false" aria-controls="track-speed-chart">Nopeusprofiili</button>
       <span id="track-speed-average"></span>
       <div class="track-speed-zoom-actions">
         <button id="track-speed-zoom-selection" type="button" disabled>Zoomaa valintaan</button>
         <button id="track-speed-zoom-reset" type="button">Koko matka</button>
         <button id="track-speed-clear-selection" type="button">Tyhjennä piste</button>
       </div>
       <span id="track-speed-selection" aria-live="polite"></span>
     </div>
     <canvas id="track-speed-chart" role="img" aria-label="Tasoitetun SOG-nopeuden kuvaaja, yksikkö solmua, aika- tai matka-akselilla"></canvas>
   </section>
</div>

<nav id="c-menu--slide-bottom" class="c-menu c-menu--slide-bottom right">
  <div id="position-info"></div>
  <button class="c-menu__close">X Sulje</button>
</nav>

<!-- Menu alkaa -->
<nav id="c-menu--slide-left" class="c-menu c-menu--slide-left">
  <div class="loki-sidebar-header">
    <a class="loki-brand" href="https://www.rantojenmies.com/" aria-label="Rantojenmies-blogi">
      <span class="loki-brand-mark" aria-hidden="true"></span>
      <span><small>'.strtoupper($config_siteHeader).'</small><strong>Sähköinen loki</strong></span>
    </a>
    <button class="c-menu__close" type="button" aria-label="Sulje sivupalkki"><span aria-hidden="true">×</span></button>
  </div>
  <ul class="c-menu__items">
  
	<!-- Loki (reitit) -->
	<li class="c-menu__item track"><span class="loki-section-title">VALITTU MATKA</span><a id="track-tracks" class="c-menu__link"><select id="path" class="loki-select" aria-label="Valitse matka"></select></a></li>
	<li class="c-menu__item track"><a id="track-date" class="c-menu__link"></a></li>
	<li class="c-menu__item track"><a id="track-time" class="c-menu__link"></a></li>
	<li class="c-menu__item track"><a id="track-duration" class="c-menu__link"></a></li>
	<li class="c-menu__item track"><a id="track-distance" class="c-menu__link"></a></li>
	<li class="c-menu__item track"><a id="track-speed" class="c-menu__link"></a></li>
	<li class="c-menu__item track"><a id="track-max-speed" class="c-menu__link"><span class="track-summary-label">Huippunopeus</span><strong id="track-max-speed-value" class="track-summary-value">–</strong></a></li>
	<li class="c-menu__item track engine-hours-item"><a id="track-enginehours" class="c-menu__link"></a><div id="track-enginehours-share" class="engine-share" hidden><div class="engine-share-title"></div><div class="engine-share-bar"><span class="engine-share-fill"></span></div><div class="engine-share-legend"><span class="engine-share-engine"></span><span class="engine-share-sail"></span></div></div>'.$input_track_enginehours.'</li>
	<li class="c-menu__item track speed-distribution-item">
		<button class="loki-section-title speed-distribution-toggle" type="button" aria-expanded="true">NOPEUSJAKAUMA</button>
		<div class="speed-distribution-note">Prosentit koskevat tunnettuja nopeusvälejä</div>
		<div id="track-speed-distribution"></div>
	</li>
	<li class="c-menu__item track">'.$button_track_editmode.'</li>
	<li class="c-menu__item track">'.$buttons_track_edit_savecancel.'</li>
	<li class="c-menu__item track">'.$button_group_kml.'</li>
	<li class="c-menu__item track">'.$button_kml_regen_all.'</li>
	<li class="c-menu__item track">'.$button_group_create.'</li>
	<!-- <li class="c-menu__item track"><a id="track-sticky-link" class="c-menu__link"></a></li> -->

	<!-- Satamat -->
	<li class="c-menu__item places place-selector">
		<div class="loki-section-title">VALITTU KOHDE</div>
		'.$input_places_name.'
		<a id="places-places" class="c-menu__link"><select id="place" class="loki-select" aria-label="Valitse kohde"></select></a>
	</li>
	<li class="c-menu__item places">'.$button_places_kml.'</li>
	<li class="c-menu__item places desc" style="display:none;"><a id="places-desc" class="c-menu__link"></a>'.$input_places_desc.'</li>
	<li class="c-menu__item places visited" style="display:none;"><a id="places-visited" class="c-menu__link"></a></li>
	<li class="c-menu__item places visited-paths" style="display:none;"><div id="places-visited-paths" class="loki-visited-history" aria-label="Aiemmat käynnit"></div></li>
	<!-- <li class="c-menu__item places"><a id="places-sticky-link" class="c-menu__link"></a></li> -->

	<!-- Tapahtumat -->
	<li class="c-menu__item events event-selector">
		<div class="loki-section-title">VALITTU TAPAHTUMA</div>
		<a id="events-events" class="c-menu__link"><select id="events" class="loki-select" aria-label="Valitse tapahtuma"></select></a>
	</li>
	<li class="c-menu__item events datetime" style="display:none;"><a id="events-datetime" class="c-menu__link"></a></li>
	<li class="c-menu__item events desc" style="display:none;"><a id="events-desc" class="c-menu__link"></a></li>
	<li class="c-menu__item events amount" style="display:none;"><a id="events-amount" class="c-menu__link"></a></li>
	<li class="c-menu__item events price" style="display:none;"><a id="events-price" class="c-menu__link"></a></li>
	<li class="c-menu__item events enginehours" style="display:none;"><a id="events-enginehours" class="c-menu__link"></a></li>
	'.$button_event_create.'
	<li class="c-menu__item events"><button id="event-stats-open" class="loki-btn" type="button">Polttoainetilastot</button></li>

	<!-- Toiminnot -->
	<li class="c-menu__item actions-menu">
		<div id="actions-menu" class="c-menu__link">
			<div class="icons track" id="track" title="Reitit" aria-label="Avaa reitit" role="button" tabindex="0" data-callback="initLog"></div>
			<div class="icons places" id="places" title="Kohteet" aria-label="Avaa kohteet" role="button" tabindex="0" data-callback="initPlaces"></div>
			<div class="icons events" id="events" title="Tapahtumat" aria-label="Avaa tapahtumat" role="button" tabindex="0" data-callback="initEvents"></div>
			<div class="icons live-passive" id="live" title="Live" aria-label="Live-sijainti" role="button" tabindex="0" aria-disabled="true" data-disabled="true"></div>
		</div>
	</li>
  </ul>
</nav>
<!-- Menu päättyy -->

<div id="c-loading"><p><img id="loading" src="'.$site_baseUrl.'/img/loading-box.gif" /><br />Aligning Stars with the Moon...</p></div>
<div id="c-mask" class="c-mask"></div>
<div id="stats-overlay" class="stats-overlay" style="display:none;">
	<div class="stats-header"><span>Polttoainetilastot</span><button id="stats-close" class="loki-btn" type="button">Sulje</button></div>
	<div id="stats-body" class="stats-container"></div>
</div>

<script type="text/javascript">
	var livePosition = '.$toiminnot['livePosition'].';
	var livePositionEnabled = "unset";
	var refreshInterval = 30;
	var activePath = "'.$toiminnot['activePath'].'";
	var activePlace = "'.$toiminnot['activePlace'].'";
	var activeEvent = "'.$toiminnot['activeEvent'].'";
	const trackerUserAuthenticated = '.($kirjautunut ? 'true' : 'false').';
	const siteHeader = "'.$config_siteName.'";
	const siteFolder = "'.$config_siteFolder.'";
</script>
<script type="text/javascript" src="'.$site_baseUrl.'/js/initMenu.js"></script>
<script type="text/javascript" src="'.$site_baseUrl.'/js/initMap.js"></script>
<script type="text/javascript" src="'.$site_baseUrl.'/js/trackSpeed.js"></script>
<script type="text/javascript" src="'.$site_baseUrl.'/js/stats.js"></script>
<script type="text/javascript" src="'.$site_baseUrl.'/merikortti/masks-data.js"></script>
<script type="text/javascript">
	var callback = '.$toiminnot['callback'].'; 
	var url = "'.$toiminnot['apiUrl'].'";
	var apiUrl = "'.$tracker_apiUrl.'";
	var headers = {
		"X-Api-Token": "'.$tracker_apiToken.'", 
		"X-Api-Imei": "'.$config_imei.'"
	};	
</script>
<script type="module" src="'.$site_baseUrl.'/merikortti/app.js?v='.$appJsVersion.'"></script>

</body>
</html>';

echo $output;

?>
