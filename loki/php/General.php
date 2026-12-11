<?php

	function url(){
	  $host = isset($_SERVER['HTTP_HOST']) && $_SERVER['HTTP_HOST'] !== ''
		? $_SERVER['HTTP_HOST']
		: $_SERVER['SERVER_NAME'];
	  return sprintf(
		"%s://%s%s",
		isset($_SERVER['HTTPS']) && $_SERVER['HTTPS'] != 'off' ? 'https' : 'http',
		$host,
		dirname($_SERVER['PHP_SELF'])
	  );
	}

    function _cleanInputs($data) {
        $clean_input = Array();
        if (is_array($data)) {
            foreach ($data as $k => $v) {
				$clean_input[$k] = _cleanInputs($v);
            }
        } else {
            $clean_input = trim(strip_tags($data));
        }
        return $clean_input;
    }

	/* Tarkistetaan kirjautuminen
	 * Kirjautuminen varmistetaan WordPressin omalla tarkistuksella (TRACKER_WP_LOAD = polku wp-load.php-tiedostoon).
	 * Pelkkään evästeen nimeen perustuva tarkistus on käytössä vain, jos TRACKER_ALLOW_COOKIE_AUTH=true. */
	$kirjautunut = false;
	$wpLoad = getenv('TRACKER_WP_LOAD');
	if ($wpLoad !== false && $wpLoad !== '' && is_file($wpLoad)) {
		require_once($wpLoad);
		$kirjautunut = function_exists('is_user_logged_in') && is_user_logged_in() && current_user_can('edit_posts');
	}
	else if (strtolower((string)getenv('TRACKER_ALLOW_COOKIE_AUTH')) === 'true') {
		$cookie_name = 'wordpress_logged_in_';
		foreach ($_COOKIE as $name => $value) {
			if (stripos($name,$cookie_name) === 0) {
				$kirjautunut = true;
				break;
			}
		}
	}

?>