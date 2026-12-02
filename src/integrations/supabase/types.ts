export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      barbers: {
        Row: {
          id: string
          name: string
          active: boolean
          created_at: string
        }
        Insert: {
          id?: string
          name: string
          active?: boolean
          created_at?: string
        }
        Update: {
          id?: string
          name?: string
          active?: boolean
          created_at?: string
        }
        Relationships: []
      }
      services: {
        Row: {
          id: string
          name: string
          duration_minutes: number
          price_ars: number
          active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          name: string
          duration_minutes: number
          price_ars: number
          active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          name?: string
          duration_minutes?: number
          price_ars?: number
          active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      barber_transfer_details: {
        Row: {
          barber_id: string
          alias: string
          cuit: string
          holder_name: string
          down_payment_ars: number
          active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          barber_id: string
          alias: string
          cuit: string
          holder_name: string
          down_payment_ars?: number
          active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          barber_id?: string
          alias?: string
          cuit?: string
          holder_name?: string
          down_payment_ars?: number
          active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      clients: {
        Row: {
          id: string
          name: string
          phone: string
          email: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          name: string
          phone: string
          email: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          name?: string
          phone?: string
          email?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      appointments: {
        Row: {
          id: string
          request_number: number
          client_id: string
          barber_id: string
          service_id: string
          booking_date: string
          start_time: string
          end_time: string
          status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED" | "NO_SHOW"
          notes: string | null
          created_at: string
          updated_at: string
          is_manual?: boolean
          origin?: "PUBLIC_WEB" | "MANUAL"
          created_by_user_id?: string | null
          created_by_display_name?: string | null
          recurring_rule_id?: string | null
          deposit_required?: boolean
          deposit_paid?: boolean
          deposit_amount_ars?: number | null
          balance_paid?: boolean
          no_show_decision?: "RETAIN" | "WAIVE" | "REFUND" | null
          no_show_refund_amount_ars?: number
          rescheduled_at?: string | null
          previous_booking_date?: string | null
          previous_start_time?: string | null
          reschedule_count?: number
        }
        Insert: {
          id?: string
          request_number?: number
          client_id: string
          barber_id: string
          service_id: string
          booking_date: string
          start_time: string
          end_time: string
          status?: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED" | "NO_SHOW"
          notes?: string | null
          created_at?: string
          updated_at?: string
          is_manual?: boolean
          origin?: "PUBLIC_WEB" | "MANUAL"
          created_by_user_id?: string | null
          created_by_display_name?: string | null
          recurring_rule_id?: string | null
          deposit_required?: boolean
          deposit_paid?: boolean
          deposit_amount_ars?: number | null
          balance_paid?: boolean
          no_show_decision?: "RETAIN" | "WAIVE" | "REFUND" | null
          no_show_refund_amount_ars?: number
          rescheduled_at?: string | null
          previous_booking_date?: string | null
          previous_start_time?: string | null
          reschedule_count?: number
        }
        Update: {
          id?: string
          request_number?: number
          client_id?: string
          barber_id?: string
          service_id?: string
          booking_date?: string
          start_time?: string
          end_time?: string
          status?: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED" | "NO_SHOW"
          notes?: string | null
          created_at?: string
          updated_at?: string
          is_manual?: boolean
          origin?: "PUBLIC_WEB" | "MANUAL"
          created_by_user_id?: string | null
          created_by_display_name?: string | null
          recurring_rule_id?: string | null
          deposit_required?: boolean
          deposit_paid?: boolean
          deposit_amount_ars?: number | null
          balance_paid?: boolean
          no_show_decision?: "RETAIN" | "WAIVE" | "REFUND" | null
          no_show_refund_amount_ars?: number
          rescheduled_at?: string | null
          previous_booking_date?: string | null
          previous_start_time?: string | null
          reschedule_count?: number
        }
        Relationships: []
      }
      appointment_no_show_exceptions: {
        Row: {
          id: string
          appointment_id: string
          decision: "RETAIN" | "WAIVE" | "REFUND"
          deposit_amount_ars: number
          refund_amount_ars: number
          reason: string
          created_by_user_id: string | null
          created_by_display_name: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          appointment_id: string
          decision: "RETAIN" | "WAIVE" | "REFUND"
          deposit_amount_ars?: number
          refund_amount_ars?: number
          reason: string
          created_by_user_id?: string | null
          created_by_display_name: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          appointment_id?: string
          decision?: "RETAIN" | "WAIVE" | "REFUND"
          deposit_amount_ars?: number
          refund_amount_ars?: number
          reason?: string
          created_by_user_id?: string | null
          created_by_display_name?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      barber_availability_slots: {
        Row: {
          id: string
          barber_id: string
          slot_date: string
          start_time: string
          end_time: string
          status: "AVAILABLE" | "UNAVAILABLE"
          internal_note: string | null
          created_at: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          id?: string
          barber_id: string
          slot_date: string
          start_time: string
          end_time: string
          status?: "AVAILABLE" | "UNAVAILABLE"
          internal_note?: string | null
          created_at?: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          id?: string
          barber_id?: string
          slot_date?: string
          start_time?: string
          end_time?: string
          status?: "AVAILABLE" | "UNAVAILABLE"
          internal_note?: string | null
          created_at?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      admin_activity_notifications: {
        Row: {
          id: string
          event_type: "AVAILABILITY_UNAVAILABLE" | "AVAILABILITY_AVAILABLE" | "APPOINTMENT_REQUESTED" | "APPOINTMENT_CONFIRMED" | "APPOINTMENT_CANCELLED" | "APPOINTMENT_RESCHEDULED"
          actor_user_id: string | null
          actor_display_name: string
          barber_id: string | null
          appointment_id: string | null
          availability_slot_id: string | null
          barber_name: string
          client_name: string | null
          event_date: string
          event_time: string | null
          created_at: string
          read_at: string | null
          previous_event_date?: string | null
          previous_event_time?: string | null
        }
        Insert: {
          id?: string
          event_type: "AVAILABILITY_UNAVAILABLE" | "AVAILABILITY_AVAILABLE" | "APPOINTMENT_REQUESTED" | "APPOINTMENT_CONFIRMED" | "APPOINTMENT_CANCELLED" | "APPOINTMENT_RESCHEDULED"
          actor_user_id?: string | null
          actor_display_name: string
          barber_id?: string | null
          appointment_id?: string | null
          availability_slot_id?: string | null
          barber_name: string
          client_name?: string | null
          event_date: string
          event_time?: string | null
          created_at?: string
          read_at?: string | null
          previous_event_date?: string | null
          previous_event_time?: string | null
        }
        Update: {
          id?: string
          event_type?: "AVAILABILITY_UNAVAILABLE" | "AVAILABILITY_AVAILABLE" | "APPOINTMENT_REQUESTED" | "APPOINTMENT_CONFIRMED" | "APPOINTMENT_CANCELLED" | "APPOINTMENT_RESCHEDULED"
          actor_user_id?: string | null
          actor_display_name?: string
          barber_id?: string | null
          appointment_id?: string | null
          availability_slot_id?: string | null
          barber_name?: string
          client_name?: string | null
          event_date?: string
          event_time?: string | null
          created_at?: string
          read_at?: string | null
          previous_event_date?: string | null
          previous_event_time?: string | null
        }
        Relationships: []
      }
      admin_activity_user_state: {
        Row: {
          notification_id: string
          user_id: string
          read_at: string | null
          dismissed_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          notification_id: string
          user_id: string
          read_at?: string | null
          dismissed_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          notification_id?: string
          user_id?: string
          read_at?: string | null
          dismissed_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_activity_user_state_notification_id_fkey"
            columns: ["notification_id"]
            isOneToOne: false
            referencedRelation: "admin_activity_notifications"
            referencedColumns: ["id"]
          },
        ]
      }
      appointment_notification_events: {
        Row: {
          id: string
          appointment_id: string
          notification_type: "NEW_REQUEST" | "CONFIRMED" | "CANCELLED"
          recipient_email: string | null
          client_name: string
          client_notes: string | null
          service_price_ars: number | null
          service_duration_minutes: number | null
          down_payment_ars: number | null
          transfer_alias: string | null
          transfer_cuit: string | null
          transfer_holder_name: string | null
          barber_name: string
          service_name: string
          booking_date: string
          start_time: string
          end_time: string
          claim_token_digest: string
          status: "PENDING" | "SENDING" | "SENT" | "FAILED"
          attempts: number
          provider_message_id: string | null
          last_error: string | null
          sent_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          appointment_id: string
          notification_type: "NEW_REQUEST" | "CONFIRMED" | "CANCELLED"
          recipient_email?: string | null
          client_name: string
          client_notes?: string | null
          service_price_ars?: number | null
          service_duration_minutes?: number | null
          down_payment_ars?: number | null
          transfer_alias?: string | null
          transfer_cuit?: string | null
          transfer_holder_name?: string | null
          barber_name: string
          service_name: string
          booking_date: string
          start_time: string
          end_time: string
          claim_token_digest: string
          status?: "PENDING" | "SENDING" | "SENT" | "FAILED"
          attempts?: number
          provider_message_id?: string | null
          last_error?: string | null
          sent_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          appointment_id?: string
          notification_type?: "NEW_REQUEST" | "CONFIRMED" | "CANCELLED"
          recipient_email?: string | null
          client_name?: string
          client_notes?: string | null
          service_price_ars?: number | null
          service_duration_minutes?: number | null
          down_payment_ars?: number | null
          transfer_alias?: string | null
          transfer_cuit?: string | null
          transfer_holder_name?: string | null
          barber_name?: string
          service_name?: string
          booking_date?: string
          start_time?: string
          end_time?: string
          claim_token_digest?: string
          status?: "PENDING" | "SENDING" | "SENT" | "FAILED"
          attempts?: number
          provider_message_id?: string | null
          last_error?: string | null
          sent_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      maintenance_operations: {
        Row: {
          id: string
          actor_user_id: string | null
          selected_statuses: Array<"PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED">
          status: "RUNNING" | "SUCCEEDED" | "FAILED"
          appointments_deleted: number
          notification_events_deleted: number
          admin_notifications_deleted: number
          error_code: string | null
          started_at: string
          completed_at: string | null
        }
        Insert: {
          id?: string
          actor_user_id?: string | null
          selected_statuses: Array<"PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED">
          status: "RUNNING" | "SUCCEEDED" | "FAILED"
          appointments_deleted?: number
          notification_events_deleted?: number
          admin_notifications_deleted?: number
          error_code?: string | null
          started_at?: string
          completed_at?: string | null
        }
        Update: {
          id?: string
          actor_user_id?: string | null
          selected_statuses?: Array<"PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED">
          status?: "RUNNING" | "SUCCEEDED" | "FAILED"
          appointments_deleted?: number
          notification_events_deleted?: number
          admin_notifications_deleted?: number
          error_code?: string | null
          started_at?: string
          completed_at?: string | null
        }
        Relationships: []
      }
      maintenance_availability_operations: {
        Row: {
          id: string
          actor_user_id: string | null
          status: "RUNNING" | "SUCCEEDED" | "FAILED"
          notifications_deleted: number
          error_code: string | null
          started_at: string
          completed_at: string | null
        }
        Insert: {
          id?: string
          actor_user_id?: string | null
          status: "RUNNING" | "SUCCEEDED" | "FAILED"
          notifications_deleted?: number
          error_code?: string | null
          started_at?: string
          completed_at?: string | null
        }
        Update: {
          id?: string
          actor_user_id?: string | null
          status?: "RUNNING" | "SUCCEEDED" | "FAILED"
          notifications_deleted?: number
          error_code?: string | null
          started_at?: string
          completed_at?: string | null
        }
        Relationships: []
      }
      staff_profiles: {
        Row: {
          user_id: string
          role: "BARBER" | "ADMIN"
          barber_id: string | null
          display_name: string
          active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          user_id: string
          role: "BARBER" | "ADMIN"
          barber_id?: string | null
          display_name: string
          active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          user_id?: string
          role?: "BARBER" | "ADMIN"
          barber_id?: string | null
          display_name?: string
          active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      service_payments: {
        Row: {
          id: string
          barber_id: string
          service_id: string | null
          service_name: "Corte" | "Corte y barba" | "Corte + barba" | "Barba" | "Otros"
          service_other_detail: string | null
          service_price_ars: number
          discount_ars: number
          final_amount_ars: number
          payment_date: string
          payment_time: string
          payment_method: "Efectivo" | "Transferencia"
          online_deposit_paid: boolean
          online_deposit_amount_ars: number
          collected_amount_ars: number
          client_name: string | null
          client_contact: string | null
          appointment_id: string | null
          created_by_user_id: string | null
          created_by_display_name: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          barber_id: string
          service_id?: string | null
          service_name: "Corte" | "Corte y barba" | "Corte + barba" | "Barba" | "Otros"
          service_other_detail?: string | null
          service_price_ars: number
          discount_ars?: number
          final_amount_ars: number
          payment_date?: string
          payment_time?: string
          payment_method: "Efectivo" | "Transferencia"
          online_deposit_paid?: boolean
          online_deposit_amount_ars?: number
          collected_amount_ars: number
          client_name?: string | null
          client_contact?: string | null
          appointment_id?: string | null
          created_by_user_id?: string | null
          created_by_display_name: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          barber_id?: string
          service_id?: string | null
          service_name?: "Corte" | "Corte y barba" | "Corte + barba" | "Barba" | "Otros"
          service_other_detail?: string | null
          service_price_ars?: number
          discount_ars?: number
          final_amount_ars?: number
          payment_date?: string
          payment_time?: string
          payment_method?: "Efectivo" | "Transferencia"
          online_deposit_paid?: boolean
          online_deposit_amount_ars?: number
          collected_amount_ars?: number
          client_name?: string | null
          client_contact?: string | null
          appointment_id?: string | null
          created_by_user_id?: string | null
          created_by_display_name?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      available_barber_slots: {
        Row: {
          id: string
          barber_id: string
          slot_date: string
          start_time: string
          end_time: string
          status: "AVAILABLE" | "UNAVAILABLE"
        }
        Relationships: []
      }
    }
    Functions: {
      request_appointment: {
        Args: {
          p_barber_name: string
          p_service_name: string
          p_booking_date: string
          p_start_time: string
          p_client_name: string
          p_client_phone: string
          p_client_email: string
          p_notes?: string | null
        }
        Returns: {
          appointment_id: string
          appointment_status: "PENDING"
          booking_date: string
          start_time: string
          end_time: string
          request_number: number
          notification_claim_token: string | null
        }[]
      }
      update_appointment_status: {
        Args: {
          p_appointment_id: string
          p_status: "CONFIRMED" | "CANCELLED" | "COMPLETED"
        }
        Returns: {
          appointment_status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED"
          notification_claim_token: string | null
        }[]
      }
      read_public_deposit_amount: {
        Args: {
          p_barber_name?: string | null
        }
        Returns: number
      }
      get_appointment_payment_details: {
        Args: {
          p_appointment_id: string
        }
        Returns: {
          appointment_id: string
          appointment_status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED"
          booking_date: string
          start_time: string
          end_time: string
          barber_id: string
          barber_name: string
          service_id: string
          service_name: string
          service_price_ars: number
          down_payment_ars: number
          client_name: string
          client_email: string
          client_phone: string
          created_at: string
        }[]
      }
      confirm_appointment_from_payment: {
        Args: {
          p_appointment_id: string
          p_order_id?: string | null
          p_paid_amount?: number | null
        }
        Returns: {
          appointment_status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED" | null
          result_code: string
          notification_claim_token: string | null
        }[]
      }
      claim_appointment_notification: {
        Args: {
          p_appointment_id: string
          p_claim_token: string
        }
        Returns: {
          notification_id: string
          notification_type: "NEW_REQUEST" | "CONFIRMED" | "CANCELLED"
          recipient_email: string | null
          client_name: string
          client_notes: string | null
          service_price_ars: number | null
          service_duration_minutes: number | null
          down_payment_ars: number | null
          transfer_alias: string | null
          transfer_cuit: string | null
          transfer_holder_name: string | null
          barber_name: string
          service_name: string
          booking_date: string
          start_time: string
          end_time: string
          dispatch_status: string
          attempt: number
        }[]
      }
      complete_appointment_notification: {
        Args: {
          p_notification_id: string
          p_claim_token: string
          p_provider_message_id: string
        }
        Returns: boolean
      }
      fail_appointment_notification: {
        Args: {
          p_notification_id: string
          p_claim_token: string
          p_error: string
        }
        Returns: boolean
      }
      record_appointment_notification_dispatch_error: {
        Args: {
          p_appointment_id: string
          p_claim_token: string
          p_error: string
        }
        Returns: boolean
      }
      retry_appointment_notification: {
        Args: { p_appointment_id: string }
        Returns: string | null
      }
      admin_cleanup_appointment_records: {
        Args: { p_statuses: Array<"PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED"> }
        Returns: {
          operation_id: string
          operation_status: "RUNNING" | "SUCCEEDED" | "FAILED"
          selected_statuses: Array<"PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED">
          appointments_deleted: number
          notification_events_deleted: number
          admin_notifications_deleted: number
          error_code: string | null
        }[]
      }
      admin_count_availability_notifications: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      admin_cleanup_availability_notifications: {
        Args: Record<PropertyKey, never>
        Returns: {
          operation_id: string
          operation_status: "RUNNING" | "SUCCEEDED" | "FAILED"
          notifications_deleted: number
          error_code: string | null
        }[]
      }
      create_availability_slots: {
        Args: {
          p_barber_id: string
          p_slot_dates: string[]
          p_start_time: string
          p_end_time?: string | null
        }
        Returns: {
          id: string
          barber_id: string
          slot_date: string
          start_time: string
          end_time: string
          status: "AVAILABLE" | "UNAVAILABLE"
          internal_note: string | null
          created_at: string
          updated_at: string
          updated_by: string | null
        }[]
      }
      read_valid_availability_starts: {
        Args: {
          p_barber_id?: string | null
          p_from_date?: string | null
          p_to_date?: string | null
        }
        Returns: {
          barber_id: string
          slot_date: string
          start_time: string
          is_exception: boolean
          compatible_services: string[]
        }[]
      }
      update_availability_slot: {
        Args: {
          p_slot_id: string
          p_status: "AVAILABLE" | "UNAVAILABLE"
          p_internal_note: string | null
        }
        Returns: {
          id: string
          barber_id: string
          slot_date: string
          start_time: string
          end_time: string
          status: "AVAILABLE" | "UNAVAILABLE"
          internal_note: string | null
          created_at: string
          updated_at: string
          updated_by: string | null
        }[]
      }
      create_manual_appointment: {
        Args: {
          p_barber_id: string
          p_service_id: string
          p_booking_date: string
          p_start_time: string
          p_client_name: string
          p_client_phone: string
          p_client_email?: string | null
          p_notes?: string | null
          p_is_recurring?: boolean
          p_duration_minutes?: number | null
          p_deposit_required?: boolean
        }
        Returns: {
          appointment_id: string
          appointment_status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED"
          booking_date: string
          start_time: string
          end_time: string
          request_number: number
          is_manual: boolean
          origin: string
          created_by_display_name: string
          recurring_rule_id: string | null
          deposit_required?: boolean
          deposit_paid?: boolean
        }[]
      }
      sync_recurring_appointment_rules: {
        Args: {
          p_horizon_days?: number
        }
        Returns: {
          rule_id: string
          target_date: string
          action_taken: string
          appointment_id: string | null
        }[]
      }
      set_recurring_rule_active: {
        Args: {
          p_rule_id: string
          p_active: boolean
        }
        Returns: boolean
      }
      delete_all_staff_activity_notifications_global: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      dismiss_all_staff_activity_notifications_personal: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      record_service_payment: {
        Args: {
          p_barber_id: string
          p_service_name: string
          p_service_other_detail?: string | null
          p_service_price_ars?: number | null
          p_discount_ars?: number
          p_payment_date?: string | null
          p_payment_time?: string | null
          p_payment_method?: string
          p_online_deposit_paid?: boolean
          p_client_name?: string | null
          p_client_contact?: string | null
          p_appointment_id?: string | null
        }
        Returns: {
          payment_id: string
          barber_id: string
          service_name: string
          final_amount_ars: number
          collected_amount_ars: number
          payment_date: string
          payment_time: string
          appointment_id: string | null
        }[]
      }
      reschedule_appointment_by_staff: {
        Args: {
          p_appointment_id: string
          p_new_booking_date: string
          p_new_start_time: string
        }
        Returns: {
          appointment_id: string
          barber_id: string
          barber_name: string
          client_name: string
          client_phone: string | null
          client_email: string | null
          service_name: string
          service_duration_minutes: number
          previous_booking_date: string
          previous_start_time: string
          booking_date: string
          start_time: string
          end_time: string
          reschedule_count: number
          rescheduled_at: string
          notification_claim_token: string | null
        }[]
      }
    }
    Enums: {
      appointment_status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED" | "NO_SHOW"
      notification_type: "NEW_REQUEST" | "CONFIRMED" | "CANCELLED" | "RESCHEDULED"
      notification_delivery_status: "PENDING" | "SENDING" | "SENT" | "FAILED"
      admin_activity_event_type: "AVAILABILITY_UNAVAILABLE" | "AVAILABILITY_AVAILABLE" | "APPOINTMENT_REQUESTED" | "APPOINTMENT_CONFIRMED" | "APPOINTMENT_CANCELLED" | "APPOINTMENT_RESCHEDULED"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
