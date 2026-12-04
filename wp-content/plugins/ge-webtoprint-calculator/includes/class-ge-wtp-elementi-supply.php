<?php

defined('ABSPATH') || exit;

final class GE_WTP_Elementi_Supply {
    private static function observed_product($product_id) {
        if (!defined('GE_WTP_ELEMENTI_SNAPSHOT') || get_post_meta($product_id, '_ge_supplier_source', true) !== 'Elementi') {
            return null;
        }
        $catalog_key = (string) get_post_meta($product_id, '_ge_public_catalog_key', true);
        $prefix = GE_WTP_Promotional_Catalog::CATALOG_KEY;
        if (strpos($catalog_key, $prefix) !== 0) return null;

        static $observed = null;
        if ($observed === null) {
            $observed = array();
            $path = GE_WTP_ELEMENTI_SNAPSHOT;
            if (is_string($path) && is_readable($path)) {
                $snapshot = json_decode((string) file_get_contents($path), true);
                if (($snapshot['source'] ?? '') === 'elementi-public-storefront' && ($snapshot['version'] ?? 0) === 1) {
                    $observed = array_column((array) ($snapshot['products'] ?? array()), 'variants', 'key');
                }
            }
        }
        return $observed[substr($catalog_key, strlen($prefix))] ?? null;
    }

    public static function apply($product_id, $config) {
        $observations = self::observed_product($product_id);
        if (!$observations) return $config;

        $by_label = array();
        foreach ($observations as $row) {
            $attributes = (array) ($row['attributes'] ?? array());
            if (!$attributes) continue;
            $label = GE_WTP_Promotional_Catalog::option_label($attributes) . ' · Precio unitario';
            // A label shared by two supplier variants is ambiguous.
            $by_label[$label] = array_key_exists($label, $by_label) ? null : $row;
        }
        $config['elementi'] = true;
        foreach ($config['options'] as $key => &$option) {
            $row = $by_label[$option['label']] ?? null;
            if (!$row) continue;
            $price = $row['publicUnitPrice'] ?? null;
            if (is_numeric($price) && $price > 0) {
                $supplier_cents = (int) round($price * 100);
                $option['price'] = max($option['price'], intdiv($supplier_cents * 6 + 4, 5) / 100);
            }
            $minimum = $row['publicMinimum'] ?? null;
            $step = $row['publicStep'] ?? null;
            $units = $row['publicUnits'] ?? null;
            if (is_int($minimum) && $minimum > 0) $option['min_qty'] = $minimum;
            if (is_int($step) && $step > 0) $option['step'] = $step;
            if (is_int($units) && $units >= 0) {
                $option['max_stock'] = $units;
                if ($units < ($option['min_qty'] ?? $config['min_qty'])) unset($config['options'][$key]);
            }
        }
        unset($option);
        return $config;
    }

    public static function validate_quantity($cart, $product_id, $key, $quantity, $option) {
        if (!isset($option['max_stock'])) return true;
        foreach ($cart->get_cart() as $line) {
            if ((int) ($line['product_id'] ?? 0) === $product_id && ($line['ge_configuration_key'] ?? '') === $key) {
                $quantity += (int) $line['quantity'];
            }
        }
        return $quantity <= $option['max_stock'];
    }

    public static function validate_cart() {
        $cart = WC()->cart;
        if (!$cart) return;
        foreach ($cart->get_cart() as $item) {
            $product_id = (int) ($item['product_id'] ?? 0);
            $config = GE_WTP_Storefront::config($product_id);
            if (empty($config['elementi'])) continue;
            $key = $item['ge_configuration_key'] ?? '';
            $option = $config['options'][$key] ?? null;
            $quantity = (int) $item['quantity'];
            $minimum = $option['min_qty'] ?? $config['min_qty'];
            $step = $option['step'] ?? $config['step'];
            $available = self::validate_quantity($cart, $product_id, $key, 0, $option);
            if (!$option || !$available || $quantity < $minimum || ($quantity - $minimum) % $step !== 0) {
                $message = sprintf('Revisá la disponibilidad y cantidad de «%s» antes de terminar la compra.', $item['data']->get_name());
                if (!wc_has_notice($message, 'error')) wc_add_notice($message, 'error');
            }
        }
    }
}
