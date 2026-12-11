	
	
	/* Generoidaan menu (vasen reuna)*/
	var slideLeft = new Menu({
	  wrapper: '#o-wrapper',
	  type: 'slide-left',
	  menuOpenerClass: '.c-button',
	  maskId: '#c-mask'
	});
	
	var slideLeftBtn = document.querySelector('#c-button--slide-left');
	$("#c-loading").css( "z-index", 199 );
	if (window.matchMedia && window.matchMedia('(max-width: 768px)').matches) {
		document.body.classList.add('loki-sidebar-closed');
		slideLeftBtn.setAttribute('aria-expanded', 'false');
		slideLeftBtn.setAttribute('aria-label', 'Avaa sivupalkki');
	}
	
	slideLeftBtn.addEventListener('click', function(e) {
	  e.preventDefault();
	  if (document.body.classList.contains('loki-sidebar-closed')) slideLeft.open();
	  else slideLeft.close();
	}); 

	
	/* Generoidaan menu (LIVE!-sijainti)*/
	var slideBottom = new Menu({
	  wrapper: '#o-wrapper',
	  type: 'slide-bottom',
	  menuOpenerClass: '.c-button',
	  maskId: '#c-mask'
	});
	
	/* Valikon muutokset */
	$('#actions-menu').click(function(event){
		
		event.stopPropagation();
		var target = $(event.target).closest('.icons')[0];
		if (!target) return;
		var liClass = target.id;
		var title = target.title;
		var callback = target.getAttribute('data-callback');		
		var disabled = target.getAttribute('data-disabled');
		if (liClass == 'live' && (disabled === 'true' || target.classList.contains('live-passive'))) return;
		
		if (liClass == 'rantojenmies') {
			/* 
			  var win = window.open('https://www.rantojenmies.com', '_blank'); 
			  win.focus();
			*/
			location.replace('https://www.rantojenmies.com');
			return false;
		}
		
		/* Päivitetään menun sisältö */
		if (disabled !== 'true') updateMenu(liClass, title, callback);
		
	});

	$('#actions-menu .icons').on('keydown', function(event) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			$(this).trigger('click');
		}
	});
	
	
	/* Päivitetään menun sisältö */
	function updateMenu(id, title, callback) {
		document.body.setAttribute('data-loki-view', id);
		$('#actions-menu .icons').removeClass('track-active places-active events-active live-active rantojenmies-active').attr('aria-pressed', 'false');
		var activeIcon = document.querySelector('#actions-menu .icons#' + id);
		if (activeIcon) {
			activeIcon.classList.add(id + '-active');
			activeIcon.setAttribute('aria-pressed', 'true');
		}
		
		/* Suoritetaan annettu funktio (jos on ajettavaa) */
		if (callback !== null) window[callback]();	
		/* Menun otsikko */
		$("#menu-header").html(title);
		/* Piilotetaan ylimääriset valikosta */
		$('.c-menu__item').not('.actions-menu').hide();
		/* Näytetään annetun luokan jäsenet */
		$('.'+id).show();		

		/* Piilotetaan lisätietokentät ryhmiltä */
		let group = $('#place').find(":selected").data('group');
		if (id == 'places' && group == 'Summary') { $('.places.desc, .places.visited, .places.visited-paths').hide(); }

	}
	
	function timer(sec) {
		
		intTimer = setInterval(function () {
			$("#position-next-refresh").html(' (aikaa päivitykseen ' + --sec + ' sekuntia...)');
		}, 1000);				
		
	}

	
	