<?php

if ( ! defined( 'ABSPATH' ) ) {
    exit;
}

require_once __DIR__ . '/class-ge-wtp-billing-issuers.php';

final class GE_WTP_Orders {
    const CART_META = '_ge_markcom_cart';

    public static function cart( $user_id = 0 ) {
        $cart = get_user_meta( $user_id ? absint( $user_id ) : get_current_user_id(), self::CART_META, true );
        return is_array( $cart ) ? $cart : array();
    }

    public static function set_cart( $cart ) {
        update_user_meta( get_current_user_id(), self::CART_META, array_values( $cart ) );
    }

    public static function add_to_cart( $product_key, $tier, $notes = '' ) {
        $product = GE_WTP_Catalog::get( $product_key );
        if ( ! $product || ! isset( $product['prices'][ $tier ] ) ) {
            return new WP_Error( 'invalid_product', 'El producto o la cantidad seleccionada no son válidos.' );
        }

        $cart = self::cart();
        $line_key = sanitize_key( $product_key . '-' . $tier );
        $cart[ $line_key ] = array(
            'line_key'    => $line_key,
            'product_key' => $product_key,
            'tier'        => (int) $tier,
            'notes'       => sanitize_textarea_field( $notes ),
        );
        self::set_cart( $cart );

        return true;
    }

    public static function remove_from_cart( $line_key ) {
        $cart = self::cart();
        foreach ( $cart as $index => $line ) {
            if ( isset( $line['line_key'] ) && hash_equals( (string) $line['line_key'], (string) $line_key ) ) {
                unset( $cart[ $index ] );
            }
        }
        self::set_cart( $cart );
    }

    public static function totals( $cart = null, $rate = null ) {
        $cart = null === $cart ? self::cart() : $cart;
        $rate = null === $rate ? GE_WTP_Catalog::exchange_rate() : (float) $rate;
        $subtotal_ars = 0;

        foreach ( $cart as $line ) {
            $product = GE_WTP_Catalog::get( $line['product_key'] );
            $tier = (int) $line['tier'];
            if ( $product && isset( $product['prices'][ $tier ] ) ) {
                $subtotal_ars += (float) $product['prices'][ $tier ] * $tier;
            }
        }

        $subtotal_usd = GE_WTP_Catalog::ars_to_usd( $subtotal_ars, $rate );
        $tax_usd = round( $subtotal_usd * 0.21, 2 );

        return array(
            'subtotal_ars' => $subtotal_ars,
            'subtotal_usd' => $subtotal_usd,
            'tax_usd'      => $tax_usd,
            'total_usd'    => $subtotal_usd + $tax_usd,
        );
    }

    public static function create_order( $po_reference, $notes ) {
        if ( ! function_exists( 'wc_create_order' ) ) {
            return new WP_Error( 'woocommerce_required', 'WooCommerce no está disponible.' );
        }

        $cart = self::cart();
        $rate = GE_WTP_Catalog::exchange_rate();
        if ( ! $cart ) {
            return new WP_Error( 'empty_cart', 'El carrito está vacío.' );
        }
        if ( $rate <= 0 ) {
            return new WP_Error( 'missing_rate', 'Graph Express debe configurar la cotización antes de emitir el pedido.' );
        }

        $user = wp_get_current_user();
        $order = wc_create_order( array( 'customer_id' => $user->ID ) );
        if ( is_wp_error( $order ) ) {
            return $order;
        }

        $order->set_currency( 'USD' );
        GE_WTP_Billing_Issuers::inherit( $order, array() );
        $order->set_billing_first_name( $user->first_name ? $user->first_name : $user->display_name );
        $order->set_billing_last_name( $user->last_name );
        $order->set_billing_email( $user->user_email );
        $order->set_billing_company( get_user_meta( $user->ID, 'billing_company', true ) );
        $order->set_billing_phone( get_user_meta( $user->ID, '_ge_whatsapp', true ) ?: get_user_meta( $user->ID, 'billing_phone', true ) );
        if ( class_exists( 'GE_WTP_Customers' ) ) {
            $addresses = GE_WTP_Customers::addresses( $user->ID );
            if ( ! empty( $addresses[0] ) ) {
                $primary = $addresses[0];
                $order->set_shipping_first_name( $primary['recipient'] ?: ( $user->first_name ?: $user->display_name ) );
                $order->set_shipping_last_name( $user->last_name );
                $order->set_shipping_company( $primary['label'] );
                $order->set_shipping_address_1( $primary['street'] );
                $order->set_shipping_city( $primary['city'] );
                $order->set_shipping_state( $primary['province'] );
                $order->set_shipping_postcode( $primary['postal_code'] );
                $order->update_meta_data( '_ge_delivery_hours', $primary['hours'] );
                $order->update_meta_data( '_ge_delivery_notes', $primary['notes'] );
                $order->update_meta_data( '_ge_delivery_phone', $primary['phone'] );
            }
            $order->update_meta_data( '_ge_customer_cuit', get_user_meta( $user->ID, '_ge_cuit', true ) );
            $order->update_meta_data( '_ge_contact_person', get_user_meta( $user->ID, '_ge_contact_person', true ) );
        }
        $order->set_payment_method( 'ge_purchase_order' );
        $order->set_payment_method_title( 'Purchase Order · pago a 30 días' );
        $order->update_meta_data( '_ge_markcom_order', 'yes' );
        $order->update_meta_data( '_ge_markcom_po_reference', sanitize_text_field( $po_reference ) );
        $order->update_meta_data( '_ge_markcom_exchange_rate', $rate );
        $order->update_meta_data( '_ge_markcom_exchange_label', GE_WTP_Catalog::exchange_label() );
        $order->update_meta_data( '_ge_markcom_exchange_updated_at', GE_WTP_Catalog::exchange_updated_at() );
        $order->update_meta_data( '_ge_markcom_notes', sanitize_textarea_field( $notes ) );
        if ( class_exists( 'GE_WTP_Reorders' ) && GE_WTP_Reorders::source_order_id() ) {
            $order->update_meta_data( '_ge_reorder_source_order_id', GE_WTP_Reorders::source_order_id() );
            $order->update_meta_data( '_ge_reuse_previous_files', 'reference-only' );
        }

        $subtotal_usd = 0;
        foreach ( $cart as $line ) {
            $product_data = GE_WTP_Catalog::get( $line['product_key'] );
            $tier = (int) $line['tier'];
            if ( ! $product_data || ! isset( $product_data['prices'][ $tier ] ) ) {
                continue;
            }

            $unit_ars = (float) $product_data['prices'][ $tier ];
            $unit_usd = GE_WTP_Catalog::ars_to_usd( $unit_ars, $rate );
            $line_total = round( $unit_usd * $tier, 2 );
            $subtotal_usd += $line_total;

            $item = new WC_Order_Item_Product();
            $product_id = GE_WTP_Catalog::product_id( $line['product_key'] );
            if ( $product_id ) {
                $item->set_product_id( $product_id );
            }
            $item->set_name( $product_data['name'] );
            $item->set_quantity( $tier );
            $item->set_subtotal( $line_total );
            $item->set_total( $line_total );
            $item->add_meta_data( 'Precio unitario ARS', 'ARS ' . number_format_i18n( $unit_ars, 2 ) );
            $item->add_meta_data( 'Tipo de cambio', $rate . ' ARS/USD' );
            $item->add_meta_data( '_ge_product_key', sanitize_key( $line['product_key'] ) );
            $item->add_meta_data( '_ge_tier', $tier );
            $item->add_meta_data( '_ge_unit_ars_snapshot', $unit_ars );
            if ( ! empty( $line['notes'] ) ) {
                $item->add_meta_data( 'Observaciones', $line['notes'] );
                $item->add_meta_data( '_ge_line_notes', $line['notes'] );
            }
            $order->add_item( $item );
        }

        $tax = round( $subtotal_usd * 0.21, 2 );
        $fee = new WC_Order_Item_Fee();
        $fee->set_name( 'IVA 21%' );
        $fee->set_amount( $tax );
        $fee->set_total( $tax );
        $order->add_item( $fee );

        $order->calculate_totals( false );
        $order->set_status( 'ge-enviado', 'Pedido enviado desde el portal Markcom.' );
        $order->save();

        if ( class_exists( 'GE_WTP_Artwork_Library' ) && class_exists( 'GE_WTP_Reorders' ) && GE_WTP_Reorders::source_order_id() ) {
            GE_WTP_Artwork_Library::copy_order_links( GE_WTP_Reorders::source_order_id(), $order );
        }

        $reference = sprintf( 'GE-MKC-%s-%05d', current_time( 'Y' ), $order->get_id() );
        $order->update_meta_data( '_ge_markcom_reference', $reference );
        $order->save();

        if ( class_exists( 'GE_WTP_Production' ) ) {
            GE_WTP_Production::ensure_order( $order );
        }

        delete_user_meta( $user->ID, self::CART_META );
        if ( class_exists( 'GE_WTP_Reorders' ) ) {
            GE_WTP_Reorders::clear_source_order();
        }

        return $order;
    }

    public static function get_orders( $limit = 50 ) {
        if ( ! function_exists( 'wc_get_orders' ) ) {
            return array();
        }

        $args = array(
            'limit'      => $limit,
            'orderby'    => 'date',
            'order'      => 'DESC',
            'meta_key'   => '_ge_markcom_order',
            'meta_value' => 'yes',
        );

        if ( ! current_user_can( 'manage_woocommerce' ) ) {
            $args['customer_id'] = get_current_user_id();
        }

        return wc_get_orders( $args );
    }

    public static function get_customer_orders( $user_id = 0, $limit = 50 ) {
        if ( ! function_exists( 'wc_get_orders' ) ) {
            return array();
        }

        $user_id = $user_id ? absint( $user_id ) : get_current_user_id();
        $user = $user_id ? get_userdata( $user_id ) : false;
        if(!$user || !GE_WTP_Portal::is_customer_user($user))return array();
        $staff=current_user_can('manage_woocommerce')||current_user_can('ge_manage_operations');
        if(!$staff && $user_id!==(int)GE_WTP_Portal::portal_customer_id())return array();
        if($staff && class_exists('GE_Organization_Runtime') && !GE_Organization_Runtime::allowed('customers',false,get_current_user_id()))return array();

        $query = array(
            'limit'   => absint( $limit ),
            'orderby' => 'date',
            'order'   => 'DESC',
            'status'  => array_values( array_diff( array_keys( wc_get_order_statuses() ), array( 'wc-checkout-draft' ) ) ),
        );
        $orders = wc_get_orders( array_merge( $query, array( 'customer_id' => $user_id ) ) );

        // Guest records are visible only after an explicit verified association.
        $guest_orders=wc_get_orders(array_merge($query,array('customer_id'=>0,'meta_key'=>'_ge_verified_guest_customer_id','meta_value'=>$user_id)));

        $unique = array();
        foreach ( array_merge( $orders, $guest_orders ) as $order ) {
            if('yes'===$order->get_meta('_ge_commercial_payment_order',true) || !GE_WTP_Portal::customer_owns_order($order,$user_id))continue;
            $unique[ $order->get_id() ] = $order;
        }
        usort(
            $unique,
            function ( $left, $right ) {
                $left_date = $left->get_date_created();
                $right_date = $right->get_date_created();
                return ( $right_date ? $right_date->getTimestamp() : 0 ) <=> ( $left_date ? $left_date->getTimestamp() : 0 );
            }
        );

        return array_slice( $unique, 0, absint( $limit ) );
    }

    public static function get_all_orders( $limit = 100 ) {
        if ( ! function_exists( 'wc_get_orders' ) || ( ! current_user_can( 'manage_woocommerce' ) && ! current_user_can( 'ge_manage_operations' ) ) ) {
            return array();
        }

        $orders = wc_get_orders(
            array(
                'type'    => 'shop_order',
                'limit'   => absint( $limit ),
                'orderby' => 'date',
                'order'   => 'DESC',
                'status'  => array_values( array_diff( array_keys( wc_get_order_statuses() ), array( 'wc-checkout-draft' ) ) ),
            )
        );
        return array_values( array_filter( $orders, function ( $order ) { return $order instanceof WC_Order && 'yes' !== $order->get_meta( '_ge_commercial_payment_order', true ); } ) );
    }
}
