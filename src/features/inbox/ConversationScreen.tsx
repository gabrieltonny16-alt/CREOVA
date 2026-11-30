import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Image, KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "../../lib/supabase";

type Message = { id: string; sender_id: string; body: string | null; created_at: string; edited_at: string | null; deleted_at: string | null; attachment_type: string | null; attachment_path: string | null; attachment_name: string | null; attachment_mime_type: string | null; attachment_size: number | null; attachment_duration_ms: number | null; attachment_url?: string | null; sender_name: string };
type Props = { conversationId: string; userId: string; title: string; onBack: () => void };

export default function ConversationScreen({ conversationId, userId, title, onBack }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [attachmentSending, setAttachmentSending] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [notice, setNotice] = useState("");
  const listRef = useRef<FlatList<Message>>(null);
  const messagesRef = useRef<Message[]>([]);
  const hasMoreRef = useRef(false);
  const loadingOlderRef = useRef(false);
  messagesRef.current = messages;
  hasMoreRef.current = hasMore;
  loadingOlderRef.current = loadingOlder;
  const messagesRef = useRef<Message[]>([]);
  const hasMoreRef = useRef(false);
  const loadingOlderRef = useRef(false);
  messagesRef.current = messages;
  hasMoreRef.current = hasMore;
  loadingOlderRef.current = loadingOlder;

  const loadMessages = useCallback(async (older = false, silent = false) => {
    if (older && (!hasMoreRef.current || loadingOlderRef.current || !messagesRef.current.length)) return;
    if (older) { loadingOlderRef.current = true; setLoadingOlder(true); }
    else if (!silent) setLoading(true);
    const oldest = messagesRef.current[0]?.created_at;
    let query = supabase.from("conversation_messages")
      .select("id,sender_id,body,created_at,edited_at,deleted_at,attachment_type,attachment_path,attachment_name,attachment_mime_type,attachment_size,attachment_duration_ms")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(50);
    if (older && oldest) {
      const oldestId = messagesRef.current[0]?.id;
      query = query.or(`created_at.lt.${oldest},and(created_at.eq.${oldest},id.lt.${oldestId})`);
    }
    const { data, error } = await query;
    if (error) {
      setNotice(error.message);
      if (!silent || older) setLoading(false);
      loadingOlderRef.current = false;
      setLoadingOlder(false);
      return;
    }
    const rows = [...(data ?? [])].reverse();
    setHasMore(rows.length === 50);
    const senderIds = [...new Set(rows.map((message) => message.sender_id))];
    const { data: profiles, error: profileError } = senderIds.length
      ? await supabase.from("profiles").select("id,display_name").in("id", senderIds)
      : { data: [], error: null };
    if (profileError) setNotice(profileError.message);
    const names = new Map((profiles ?? []).map((person) => [person.id, person.display_name]));
    const withNames = await Promise.all(rows.map(async (message) => {
      let attachmentUrl: string | null = null;
      if (message.attachment_path && !message.deleted_at) {
        const { data: signed, error: signedError } = await supabase.storage
          .from("creova-chat-media").createSignedUrl(message.attachment_path, 3600);
        if (signedError) setNotice("A media attachment couldn't be opened.");
        else attachmentUrl = signed?.signedUrl ?? null;
      }
      return { ...message, attachment_url: attachmentUrl, sender_name: names.get(message.sender_id) ?? "CREOVA member" };
    })) as Message[];
    setMessages((current) => {
      const combined = older ? [...withNames, ...current] : [...current, ...withNames];
      return [...new Map(combined.map((message) => [message.id, message])).values()]
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
    });
    if (!silent || older) setLoading(false);
    loadingOlderRef.current = false;
    setLoadingOlder(false);
    if (!older && !silent) setTimeout(() => listRef.current?.scrollToEnd({ animated: false }), 80);
  }, [conversationId]);

  useEffect(() => {
    let channel: RealtimeChannel | null = null;
    const markRead = () => {
      void supabase.from("conversation_members")
        .update({ last_read_at: new Date().toISOString() })
        .eq("conversation_id", conversationId)
        .eq("user_id", userId);
    };
    channel = supabase.channel(`conversation:${conversationId}`)
      .on("postgres_changes", {
        event: "*", schema: "public", table: "conversation_messages",
        filter: `conversation_id=eq.${conversationId}`
      }, () => {
        void loadMessages(false, true);
        markRead();
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          void loadMessages();
          markRead();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setNotice("Live updates are temporarily unavailable. You can still refresh this conversation.");
        }
      });
    return () => { if (channel) void supabase.removeChannel(channel); };
  }, [conversationId, userId, loadMessages]);

  const sendMessage = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setNotice("");
    const { error } = await supabase.from("conversation_messages").insert({ conversation_id: conversationId, sender_id: userId, body });
    if (error) setNotice(error.message);
    else { setDraft(""); await loadMessages(); }
    setSending(false);
  };

  const sendAttachment = async () => {
    if (attachmentSending) return;
    setNotice("");
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images", "videos"],
      allowsMultipleSelection: false,
      quality: 0.85,
      videoMaxDuration: 120
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    if (asset.fileSize && asset.fileSize > 25 * 1024 * 1024) {
      setNotice("Choose a file smaller than 25 MB.");
      return;
    }
    const mimeType = asset.mimeType ?? (asset.type === "video" ? "video/mp4" : "image/jpeg");
    const supportedMimeTypes = ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "video/webm"];
    if (!supportedMimeTypes.includes(mimeType)) {
      setNotice("Use a JPG, PNG, WebP, MP4, MOV or WebM file for chat attachments.");
      return;
    }
    const durationMs = asset.duration && asset.duration > 0 ? Math.round(asset.duration) : null;
    if (durationMs !== null && durationMs > 120000) {
      setNotice("Chat videos can be up to 2 minutes long.");
      return;
    }
    setAttachmentSending(true);
    const originalName = asset.fileName ?? (asset.type === "video" ? "video.mp4" : "photo.jpg");
    const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-90);
    const path = conversationId + "/" + userId + "/" + Date.now() + "-" + safeName;
    try {
      const response = await fetch(asset.uri);
      const fileBlob = await response.blob();
      const { error: uploadError } = await supabase.storage.from("creova-chat-media")
        .upload(path, fileBlob, { contentType: mimeType, upsert: false });
      if (uploadError) throw uploadError;
      const { error: insertError } = await supabase.from("conversation_messages").insert({
        conversation_id: conversationId, sender_id: userId, body: null,
        attachment_type: asset.type === "video" ? "video" : "image",
        attachment_path: path, attachment_name: originalName,
        attachment_mime_type: mimeType, attachment_size: asset.fileSize ?? fileBlob.size,
        attachment_duration_ms: durationMs
      });
      if (insertError) {
        await supabase.storage.from("creova-chat-media").remove([path]);
        throw insertError;
      }
      await loadMessages();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The attachment couldn't be sent.");
    } finally {
      setAttachmentSending(false);
    }
  };

  const saveEdit = async () => {
    if (!editingId) return;
    const { error } = await supabase.rpc("creova_edit_conversation_message", { p_message_id: editingId, p_body: editDraft });
    if (error) setNotice(error.message);
    else { setEditingId(null); setEditDraft(""); await loadMessages(); }
  };

  const deleteMessage = async (messageId: string) => {
    const { error } = await supabase.rpc("creova_delete_conversation_message", { p_message_id: messageId });
    if (error) setNotice(error.message);
    else await loadMessages();
  };

  if (loading) return <View style={styles.loading}><ActivityIndicator color="#8CB8FF" /></View>;

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={8}>
      <View style={styles.header}>
        <Pressable onPress={onBack} style={styles.back}><Text style={styles.backText}>‹ BACK</Text></Pressable>
        <Text numberOfLines={1} style={styles.title}>{title}</Text>
        <View style={{ width: 54 }} />
      </View>
      {notice ? <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text> : null}
      <FlatList ref={listRef} data={messages} keyExtractor={(item) => item.id} maintainVisibleContentPosition={{ minIndexForVisible: 1 }} contentContainerStyle={styles.messageList}
        ListHeaderComponent={hasMore ? <Pressable disabled={loadingOlder} onPress={() => void loadMessages(true)} style={styles.loadOlder}>{loadingOlder ? <ActivityIndicator size="small" color="#8CB8FF" /> : <Text style={styles.loadOlderText}>LOAD OLDER MESSAGES</Text>}</Pressable> : null}
        ListEmptyComponent={<Text style={styles.empty}>This is the beginning of your conversation.</Text>}
        renderItem={({ item }) => {
          const mine = item.sender_id === userId;
          return <View style={[styles.messageRow, mine && styles.mineRow]}>
            <View style={[styles.bubble, mine ? styles.mineBubble : styles.theirBubble]}>
              {!mine ? <Text style={styles.sender}>{item.sender_name}</Text> : null}
              {editingId === item.id ? (
                <View style={{ gap: 7 }}>
                  <TextInput value={editDraft} onChangeText={setEditDraft} multiline style={styles.editInput} />
                  <View style={styles.messageActions}><Pressable onPress={() => void saveEdit()}><Text style={styles.actionText}>SAVE</Text></Pressable><Pressable onPress={() => setEditingId(null)}><Text style={styles.mutedAction}>CANCEL</Text></Pressable></View>
                </View>
              ) : <>
                {item.deleted_at ? <Text style={styles.body}>Message deleted</Text> : item.body ? <Text style={styles.body}>{item.body}</Text> : null}
                {!item.deleted_at && item.attachment_url && item.attachment_type === "image" ? <Image source={{ uri: item.attachment_url }} style={styles.attachmentImage} resizeMode="cover" accessibilityLabel={item.attachment_name ?? "Shared image"} /> : null}
                {!item.deleted_at && item.attachment_url && item.attachment_type === "video" ? <Pressable onPress={() => void Linking.openURL(item.attachment_url!)} style={styles.videoAttachment}><Text style={styles.videoText}>▶  OPEN VIDEO</Text><Text style={styles.videoName}>{item.attachment_name ?? "Video attachment"}</Text></Pressable> : null}
              </>}
              <View style={styles.metaRow}><Text style={styles.meta}>{new Date(item.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}{item.edited_at && !item.deleted_at ? " · edited" : ""}</Text>
                {mine && !item.deleted_at && editingId !== item.id ? <View style={styles.messageActions}>
                  <Pressable onPress={() => { setEditingId(item.id); setEditDraft(item.body ?? ""); }}><Text style={styles.mutedAction}>EDIT</Text></Pressable>
                  <Pressable onPress={() => void deleteMessage(item.id)}><Text style={styles.mutedAction}>DELETE</Text></Pressable>
                </View> : null}
              </View>
            </View>
          </View>;
        }}
      />
      <View style={styles.composer}>
        <TextInput value={draft} onChangeText={setDraft} placeholder="Write a message…" placeholderTextColor="#71809A" multiline maxLength={5000} style={styles.input} />
        <Pressable disabled={sending || !draft.trim()} onPress={() => void sendMessage()} style={[styles.send, (!draft.trim() || sending) && styles.disabled]}>
          {sending ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.sendText}>SEND</Text>}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
 screen:{flex:1,backgroundColor:"#070A12"},loading:{flex:1,alignItems:"center",justifyContent:"center",backgroundColor:"#070A12"},
 loadOlder:{alignSelf:"center",paddingHorizontal:13,paddingVertical:8,marginBottom:6,borderRadius:9,backgroundColor:"#101D32"},loadOlderText:{color:"#8CB8FF",fontSize:9,fontWeight:"900"},\n attachmentImage:{width:210,height:180,borderRadius:9,marginTop:7,backgroundColor:"#0D1322"},videoAttachment:{marginTop:7,padding:12,borderRadius:9,backgroundColor:"#0D1322",gap:4},videoText:{color:"#8CB8FF",fontSize:10,fontWeight:"900"},videoName:{color:"#B7C5DB",fontSize:9},\n header:{minHeight:48,paddingHorizontal:12,flexDirection:"row",alignItems:"center",justifyContent:"space-between",borderBottomWidth:1,borderBottomColor:"#1A2235"},
 back:{minWidth:54},backText:{color:"#8CB8FF",fontSize:10,fontWeight:"900"},title:{color:"#F4F7FF",fontSize:13,fontWeight:"800",flex:1,textAlign:"center"},
 notice:{color:"#F0B7A8",fontSize:10,paddingHorizontal:12,paddingVertical:5},messageList:{padding:12,gap:10,flexGrow:1,justifyContent:"flex-end"},
 empty:{color:"#71809A",fontSize:11,textAlign:"center",marginVertical:30},messageRow:{flexDirection:"row",justifyContent:"flex-start"},mineRow:{justifyContent:"flex-end"},
 bubble:{maxWidth:"86%",borderRadius:15,paddingHorizontal:11,paddingTop:8,paddingBottom:6},mineBubble:{backgroundColor:"#1B3D6C",borderBottomRightRadius:4},theirBubble:{backgroundColor:"#111B2B",borderBottomLeftRadius:4},
 sender:{color:"#8CB8FF",fontSize:9,fontWeight:"900",marginBottom:4},body:{color:"#F4F7FF",fontSize:12,lineHeight:18},metaRow:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:10,marginTop:5},
 meta:{color:"#8FA4C5",fontSize:8},messageActions:{flexDirection:"row",gap:10},mutedAction:{color:"#A8C6F3",fontSize:8,fontWeight:"800"},actionText:{color:"#FFFFFF",fontSize:9,fontWeight:"900"},
 editInput:{minWidth:170,color:"#FFFFFF",fontSize:12,borderWidth:1,borderColor:"#5576A6",borderRadius:7,padding:7},composer:{flexDirection:"row",alignItems:"flex-end",gap:8,padding:10,borderTopWidth:1,borderTopColor:"#1A2235"},
 attach:{width:38,height:42,borderRadius:12,backgroundColor:"#111B2B",alignItems:"center",justifyContent:"center",borderWidth:1,borderColor:"#26344D"},attachText:{color:"#8CB8FF",fontSize:24,fontWeight:"400",marginTop:-3},\n input:{flex:1,maxHeight:110,minHeight:42,borderWidth:1,borderColor:"#26344D",borderRadius:13,paddingHorizontal:12,paddingVertical:10,color:"#F4F7FF",backgroundColor:"#0D1322",fontSize:12},
 send:{minHeight:42,minWidth:58,alignItems:"center",justifyContent:"center",borderRadius:12,backgroundColor:"#244F91",paddingHorizontal:10},sendText:{color:"#FFFFFF",fontSize:9,fontWeight:"900"},disabled:{opacity:.45}
});
