(function () {
    'use strict';
    var legacyMoney = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
    document.querySelectorAll('[data-ge-storefront]').forEach(function (form) {
        var decimals = Number(form.dataset.priceDecimals || 0);
        var money = decimals ? new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : legacyMoney;
        var taxMultiplier = Number(form.dataset.taxMultiplier || 1.21);
        var netMultiplier = Number(form.dataset.netMultiplier || 1);
        var catalogOptions = JSON.parse(form.dataset.options || '{}');
        var optionDetails = form.querySelector('[data-ge-option-details]');
        var select = form.querySelector('[data-ge-option]');
        var selectors = Array.prototype.slice.call(form.querySelectorAll('[data-ge-selector]'));
        var optionMap = JSON.parse(form.dataset.optionMap || '{}');
        var mappedCombinations = Object.keys(optionMap).map(function (key) { return key.split('|'); });
        var submit = form.querySelector('.ge-storefront-submit');
        var quantity = form.querySelector('[data-ge-quantity]');
        var price = form.querySelector('[data-ge-price]');
        var base = form.querySelector('[data-ge-base]');
        var windBase = form.querySelector('[data-ge-wind-base]');
        var windBaseSummary = form.querySelector('[data-ge-wind-base-summary]');
        var width = form.querySelector('[data-ge-width]');
        var height = form.querySelector('[data-ge-height]');
        var length = form.querySelector('[data-ge-length]');
        var rollWidths = JSON.parse(form.dataset.rollWidths || '[]');
        var rollHint = form.querySelector('[data-ge-roll-hint]');
        var r2Files = form.querySelector('[data-ge-r2-files]');
        var r2Claims = form.querySelector('[data-ge-r2-claims]');
        var r2Button = form.querySelector('[data-ge-r2-upload-button]');
        var r2Status = form.querySelector('[data-ge-r2-status]');
        var uploadProgress = form.querySelector('[data-ge-upload-progress]');
        var submitButton = form.querySelector('.ge-storefront-submit');

        function merchandiseChoices(field, index) {
        if (!form.classList || !form.classList.contains('ge-storefront-merchandising') || field.options.length > 12) { return null; }
            var nativeField = field.closest('label');
            var caption = nativeField && nativeField.querySelector('span');
            if (!caption) { return null; }

            var colors = {
                'amarillo': '#f6c644', 'azul': '#3082de', 'azul francia': '#224cc9', 'azul marino': '#142848',
                'blanco': '#fff', 'celeste': '#8fd0f3', 'gris': '#858995', 'natural': '#e6d6ba',
                'naranja': '#e97636', 'negro': '#21232b', 'plateado': '#bcc3cc', 'rojo': '#d44349',
                'rosa': '#ec9eb6', 'tostado': '#aa8561', 'verde': '#348357', 'verde ingles': '#1e493b',
                'violeta': '#7652b0'
            };
            var group = document.createElement('fieldset');
            group.className = 'ge-merch-choices';
            var legend = document.createElement('legend');
            legend.textContent = caption.textContent;
            group.appendChild(legend);

            var list = document.createElement('div');
            list.className = 'ge-merch-choice-list';
            group.appendChild(list);
            var entries = Array.prototype.map.call(field.options, function (option) {
                var label = document.createElement('label');
                var input = document.createElement('input');
                input.type = 'radio';
                input.name = 'ge_merch_choice_' + index;
                input.value = option.value;
                label.appendChild(input);

                var chip = document.createElement('span');
                chip.className = 'ge-merch-choice-chip';
                var colorName = option.textContent.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                if (field.dataset.geSelector === 'color' && Object.prototype.hasOwnProperty.call(colors, colorName)) {
                    var swatch = document.createElement('span');
                    swatch.className = 'ge-merch-choice-swatch';
                    swatch.setAttribute('aria-hidden', 'true');
                    swatch.style.backgroundColor = colors[colorName];
                    chip.appendChild(swatch);
                }
                chip.appendChild(document.createTextNode(option.textContent.trim()));
                label.appendChild(chip);
                list.appendChild(label);

                input.addEventListener('change', function () {
                    if (input.checked && !option.disabled) {
                        field.value = option.value;
                        field.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                });
                return { label: label, input: input, option: option };
            });

            nativeField.classList.add('ge-merch-native-enhanced');
            nativeField.after(group);
            return function () {
                entries.forEach(function (entry) {
                    entry.label.hidden = entry.option.hidden;
                    entry.input.disabled = entry.option.disabled;
                    entry.input.checked = field.value === entry.option.value;
                });
            };
        }
        var syncMerchandise = selectors.map(merchandiseChoices).filter(Boolean);
        function refreshSelectors() {
            if (!selectors.length) { return; }
            selectors.forEach(function (field, fieldIndex) {
                Array.prototype.slice.call(field.options).forEach(function (candidate) {
                    var available = mappedCombinations.some(function (parts) {
                        if (parts[fieldIndex] !== candidate.value) { return false; }
                        for (var previous = 0; previous < fieldIndex; previous += 1) {
                            if (parts[previous] !== selectors[previous].value) { return false; }
                        }
                        return true;
                    });
                    candidate.disabled = !available;
                    candidate.hidden = !available;
                });
                if (field.options[field.selectedIndex] && field.options[field.selectedIndex].disabled) {
                    var replacement = Array.prototype.slice.call(field.options).find(function (candidate) { return !candidate.disabled; });
                    if (replacement) { field.value = replacement.value; }
                }
                var wrapper = field.closest('label');
                if (wrapper) { wrapper.hidden = field.value === '__none__'; }
            });
            syncMerchandise.forEach(function (sync) { sync(); });
            var combination = selectors.map(function (field) { return field.value; }).join('|');
            if (optionMap[combination] && select.querySelector('option[value="' + optionMap[combination] + '"]')) {
                select.value = optionMap[combination];
                var selected = select.options[select.selectedIndex];
                if (selected.dataset.fixed) { quantity.value = selected.dataset.fixed; }
                if (submit) { submit.disabled = false; }
            } else if (submit) {
                submit.disabled = true;
            }
        }
        function applyQuantityRule(reset) {
            var option = select.options[select.selectedIndex];
            var minimum = Math.max(1, Number(option.dataset.min || 1));
            var step = Math.max(1, Number(option.dataset.step || 1));
            var current = Math.max(1, Number(quantity.value || minimum));
            quantity.min = String(minimum);
            quantity.step = String(step);
            if (reset || current < minimum || (current - minimum) % step !== 0) {
                quantity.value = String(minimum);
            }
        }
        function update() {
            var option = select.options[select.selectedIndex];
            var factor = 1;
            if (width && height) {
                var requestedWidth = Math.max(0.01, Number(width.value || 0));
                var billedWidth = rollWidths.length ? rollWidths.find(function (candidate) { return Number(candidate) >= requestedWidth; }) : requestedWidth;
                if (rollWidths.length && !billedWidth) {
                    if (rollHint) rollHint.textContent = 'Para este tamaño, consultanos por una cotización especial.';
                    price.textContent = 'Consultar';
                    if (base) base.textContent = '';
                    return;
                }
                factor = (billedWidth / 100) * Math.max(0.01, Number(height.value || 0) / 100);
                if (rollHint) rollHint.textContent = 'Tamaño final: ' + requestedWidth + ' × ' + height.value + ' cm. Precio actualizado.';
            }
            if (length) { factor = Math.max(0.01, Number(length.value || 0) / 100); }
            var count = Math.max(1, Number(quantity.value || 1));
            var accessory = 0;
            if (windBase) {
                var heightMatch = (option.textContent || '').match(/^(\d+)\s*·/);
                var flagHeight = heightMatch ? Number(heightMatch[1]) : 0;
                Array.prototype.slice.call(windBase.options).forEach(function (candidate) {
                    var maximum = Number(candidate.dataset.maxHeight || 0);
                    candidate.disabled = !!(maximum && flagHeight > maximum);
                    candidate.hidden = candidate.disabled;
                });
                var baseReset = windBase.options[windBase.selectedIndex].disabled;
                if (baseReset) { windBase.value = ''; }
                var chosenBase = windBase.options[windBase.selectedIndex];
                accessory = Number(chosenBase.dataset.price || 0) * count;
                if (windBaseSummary) { windBaseSummary.textContent = windBase.value ? count + ' windbanners + ' + count + ' bases. Bases: ' + money.format(accessory) + ' + IVA. Incluidas en el total de abajo.' : (baseReset ? 'Para esta altura, elegí otra base. ' : '') + 'Sin base. Podés agregar una por cada windbanner.'; }
            }
            var total = Number(option.dataset.price || 0) * factor * count + accessory;
            price.textContent = money.format(decimals ? total * netMultiplier : Math.round(total * netMultiplier)) + ' + IVA';
            if (optionDetails) { var detail = catalogOptions[option.value]; optionDetails.textContent = detail && detail.source_id ? [detail.includes, detail.description, 'Cantidad mínima: ' + detail.min_qty + '. Múltiplo: ' + detail.step + '.'].filter(Boolean).join(' ') : ''; }
            if (base) { base.textContent = 'Total con IVA: ' + money.format(decimals ? total * taxMultiplier : Math.round(total * taxMultiplier)); }
        }
        select.addEventListener('change', function () { applyQuantityRule(true); update(); });
        selectors.forEach(function (field) {
            field.addEventListener('change', function () { refreshSelectors(); select.dispatchEvent(new Event('change', { bubbles: true })); });
        });
        quantity.addEventListener('input', update);
        if (windBase) { windBase.addEventListener('change', update); }
        [width, height, length].forEach(function (field) { if (field) { field.addEventListener('input', update); } });
        if (r2Files && r2Claims && r2Button && window.geR2Upload) {
            var uploading = false;
            function setUploadStatus(message, error) {
                r2Status.textContent = message;
                r2Status.classList.toggle('is-error', !!error);
            }
            function fingerprint(files) {
                return files.map(function (file) { return [file.name, file.size, file.lastModified].join(':'); }).join('|');
            }
            r2Files.addEventListener('change', function () {
                r2Claims.value = '[]';
                r2Files.dataset.uploadedFingerprint = '';
                setUploadStatus(r2Files.files.length ? r2Files.files.length + ' archivo(s) seleccionado(s). Falta subirlos.' : 'Todavía no hay archivos cargados.', false);
            });
            r2Button.addEventListener('click', function () {
                if (uploading) { return; }
                var files = Array.prototype.slice.call(r2Files.files || []);
                var total = files.reduce(function (sum, file) { return sum + file.size; }, 0);
                if (!files.length) { setUploadStatus('Elegí al menos un archivo.', true); return; }
                if (files.length > Number(geR2Upload.maxFiles) || files.some(function (file) { return file.size < 1 || file.size > Number(geR2Upload.maxFileBytes); }) || total > Number(geR2Upload.maxTotalBytes)) {
                    setUploadStatus('Revisá la cantidad y el tamaño de los archivos.', true); return;
                }
                var turnstile = form.querySelector('[name="cf-turnstile-response"]');
                if (geR2Upload.requiresTurnstile && (!turnstile || !turnstile.value)) { setUploadStatus('Completá primero la validación de seguridad.', true); return; }
                uploading = true; r2Button.disabled = true; if (submitButton) { submitButton.disabled = true; }
                if (uploadProgress) { uploadProgress.hidden = false; uploadProgress.value = 0; }
                setUploadStatus('Preparando la carga privada…', false);
                var body = new FormData();
                body.append('action', geR2Upload.action);
                body.append('nonce', geR2Upload.nonce);
                if (turnstile && turnstile.value) { body.append('cf-turnstile-response', turnstile.value); }
                body.append('files', JSON.stringify(files.map(function (file) { return { name: file.name, size: file.size, type: file.type || 'application/octet-stream' }; })));
                fetch(geR2Upload.ajaxUrl, { method: 'POST', credentials: 'same-origin', body: body })
                    .then(function (response) { return response.json().then(function (data) { if (!response.ok || !data.success) { throw new Error(data.data && data.data.message ? data.data.message : 'No se pudo autorizar la carga.'); } return data.data.uploads; }); })
                    .then(function (uploads) {
                        var completed = [];
                        return uploads.reduce(function (chain, upload, index) {
                            return chain.then(function () {
                                setUploadStatus('Subiendo ' + (index + 1) + ' de ' + uploads.length + ': ' + upload.name, false);
                                return new Promise(function (resolve, reject) {
                                    var request = new XMLHttpRequest();
                                    request.open('PUT', upload.url, true);
                                    request.withCredentials = true;
                                    request.setRequestHeader('Content-Type', upload.mime || 'application/octet-stream');
                                    request.upload.onprogress = function (event) {
                                        if (!event.lengthComputable) { return; }
                                        var percent = Math.round(((index + event.loaded / event.total) / uploads.length) * 100);
                                        if (uploadProgress) { uploadProgress.value = percent; }
                                        setUploadStatus('Subiendo ' + (index + 1) + ' de ' + uploads.length + ' · ' + percent + '%', false);
                                    };
                                    request.onload = function () {
                                        if (request.status < 200 || request.status >= 300) { reject(new Error('El almacenamiento privado rechazó el archivo ' + upload.name + '.')); return; }
                                        completed.push({ token: upload.token });
                                        resolve();
                                    };
                                    request.onerror = function () { reject(new Error('Se interrumpió la carga de ' + upload.name + '.')); };
                                    request.send(files[index]);
                                });
                            });
                        }, Promise.resolve()).then(function () { return completed; });
                    })
                    .then(function (claims) {
                        r2Claims.value = JSON.stringify(claims);
                        r2Files.dataset.uploadedFingerprint = fingerprint(files);
                        if (uploadProgress) { uploadProgress.value = 100; }
                        setUploadStatus(claims.length + ' archivo(s) cargado(s) y listo(s) para vincular al pedido.', false);
                    })
                    .catch(function (error) {
                        r2Claims.value = '[]';
                        if (uploadProgress) { uploadProgress.hidden = true; }
                        setUploadStatus(error.message || 'La carga no pudo completarse.', true);
                    })
                    .then(function () {
                        uploading = false; r2Button.disabled = false; if (submitButton) { submitButton.disabled = false; }
                        if (geR2Upload.requiresTurnstile && window.turnstile && typeof window.turnstile.reset === 'function') { window.turnstile.reset(); }
                    });
            });
            form.addEventListener('submit', function (event) {
                var files = Array.prototype.slice.call(r2Files.files || []);
                if (uploading || (files.length && r2Files.dataset.uploadedFingerprint !== fingerprint(files))) {
                    event.preventDefault();
                    setUploadStatus(uploading ? 'Esperá a que termine la carga.' : 'Subí los archivos antes de agregar el producto al carrito.', true);
                }
            });
        }
        refreshSelectors();
        applyQuantityRule(false);
        update();
        if (form.classList && form.classList.contains('ge-storefront-merchandising')) {
            improveMerchandiseGallery(form);
        }
    });

    function improveMerchandiseGallery(configurator) {
        var product = configurator.closest('.product');
        var gallery = product && product.querySelector('.woocommerce-product-gallery, .product-images-wrap');
        var slider = gallery && gallery.querySelector('.slider-for');
        if (!slider || slider.classList.contains('slick-initialized') || gallery.querySelector('.ge-merch-thumbnails')) { return; }

        var slides = Array.prototype.filter.call(slider.children, function (slide) {
            var image = slide.querySelector('img');
            return slide.classList.contains('product-image-item') && image && image.getAttribute('src');
        });
        if (slides.length < 2) { return; }

        var thumbnails = document.createElement('div');
        thumbnails.className = 'ge-merch-thumbnails';
        thumbnails.setAttribute('role', 'group');
        thumbnails.setAttribute('aria-label', 'Fotos del producto');
        var buttons = slides.map(function (slide, index) {
            var featured = slide.querySelector('img');
            var button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('aria-label', 'Ver foto ' + (index + 1) + ' de ' + slides.length);
            var image = document.createElement('img');
            image.src = featured.currentSrc || featured.getAttribute('src');
            image.alt = '';
            image.loading = 'lazy';
            image.width = 72;
            image.height = 72;
            button.appendChild(image);
            button.addEventListener('click', function () { show(index); });
            thumbnails.appendChild(button);
            return button;
        });

        function show(index) {
            slides.forEach(function (slide, slideIndex) {
                var selected = index === slideIndex;
                slide.hidden = !selected;
                slide.classList.toggle('ge-merch-active-image', selected);
                buttons[slideIndex].setAttribute('aria-pressed', String(selected));
            });
        }

        gallery.classList.add('ge-merch-gallery');
        gallery.appendChild(thumbnails);
        show(0);
    }
}());
