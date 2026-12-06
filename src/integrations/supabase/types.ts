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
      events: {
        Row: {
          couple_association: string
          created_at: string
          gallery_closes_at: string | null
          id: string
          status: string
          title: string
          watermark_text: string | null
        }
        ComputedFields: never
        Insert: {
          couple_association: string
          created_at?: string
          gallery_closes_at?: string | null
          id?: string
          status: string
          title: string
          watermark_text?: string | null
        }
        Update: {
          couple_association?: string
          created_at?: string
          gallery_closes_at?: string | null
          id?: string
          status?: string
          title?: string
          watermark_text?: string | null
        }
        Relationships: []
      }
      guests: {
        Row: {
          attending_for: string
          created_at: string
          id: string
          mobile: string
          name: string
        }
        ComputedFields: never
        Insert: {
          attending_for: string
          created_at?: string
          id?: string
          mobile: string
          name: string
        }
        Update: {
          attending_for?: string
          created_at?: string
          id?: string
          mobile?: string
          name?: string
        }
        Relationships: []
      }
      photos: {
        Row: {
          created_at: string
          event_id: string
          guest_id: string | null
          id: string
          media_type: string
          storage_url: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_id: string
          guest_id?: string | null
          id?: string
          media_type?: string
          storage_url: string
        }
        Update: {
          created_at?: string
          event_id?: string
          guest_id?: string | null
          id?: string
          media_type?: string
          storage_url?: string
        }
        Relationships: [
          {
            foreignKeyName: "photos_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photos_guest_id_fkey"
            columns: ["guest_id"]
            isOneToOne: false
            referencedRelation: "guests"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      check_guest_session: { Args: { _guest_id: string }; Returns: boolean }
      fetch_events_secure: {
        Args: { _attending_for?: string }
        Returns: {
          couple_association: string
          created_at: string
          gallery_closes_at: string
          id: string
          status: string
          title: string
          watermark_text: string
        }[]
      }
      get_photo_signed_url: {
        Args: { _photo_id: string; _ttl_seconds?: number }
        Returns: string
      }
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      list_active_events: {
        Args: Record<PropertyKey, never>
        Returns: {
          couple_association: string
          gallery_closes_at: string
          id: string
          status: string
          title: string
          watermark_text: string
        }[]
      }
      list_event_photos: {
        Args: {
          _event_id: string
          _limit?: number
          _offset?: number
          _ttl_seconds?: number
        }
        Returns: {
          couple_association: string
          created_at: string
          event_id: string
          guest_name: string
          id: string
          signed_url: string
        }[]
      }
      list_public_events: {
        Args: Record<PropertyKey, never>
        Returns: {
          couple_association: string
          created_at: string
          gallery_closes_at: string
          id: string
          status: string
          title: string
          watermark_text: string
        }[]
      }
      register_or_fetch_guest: {
        Args: { _mobile: string; _name: string }
        Returns: {
          attending_for: string
          id: string
          is_new: boolean
          mobile: string
          name: string
        }[]
      }
      set_active_event: { Args: { _event_id: string }; Returns: undefined }
      update_guest_attending: {
        Args: { _attending_for: string; _guest_id: string }
        Returns: undefined
      }
      upload_photo_secure: {
        Args: {
          _event_id: string
          _guest_id: string
          _media_type?: string
          _storage_url: string
        }
        Returns: string
      }
    }
    Enums: {
      [_ in never]: never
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
