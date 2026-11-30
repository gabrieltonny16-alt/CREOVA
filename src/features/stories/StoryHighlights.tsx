import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { supabase } from "../../lib/supabase";

type Story = { id: string; media_path: string; media_type: "image" | "video"; caption: string; duration_seconds: number | null; created_at: string };
type Highlight = { id: string; title: string; position: number; created_at: string };
type Item = { id: string; highlight_id: string; media_path: string; media_type: "image" | "video"; caption: string; position: number; signedUrl: string };
type Props = { userId: string };

const STORY_BUCKET = "creova-stories";
const HIGHLIGHT_BUCKET = "creova-highlights";

function mimeForPath(path: string, mediaType: "image" | "video") {
  const ext = path.split(".").pop()?.toLowerCase();
  const types: Record<string, string> = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
    mp4: "video/mp4", mov: "video/quicktime", qt: "video/quicktime", webm: "video/webm",
  };
  const mime = ext ? types[ext] : undefined;
  return mime && mime.startsWith(mediaType + "/") ? mime : mediaType === "image" ? "image/jpeg" : "video/mp4";
}

export default function StoryHighlights({ userId }: Props) {
  const [stories, setStories] = useState<Story[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setNotice("");
    try {
      const [storyResult, highlightResult] = await Promise.all([
        supabase.from("stories").select("id,media_path,media_type,caption,duration_seconds,created_at")
          .eq("user_id", userId).gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(30),
        supabase.from("story_highlights").select("id,title,position,created_at")
          .eq("user_id", userId).order("position", { ascending: true }).order("created_at", { ascending: true }),
      ]);
      if (storyResult.error) throw storyResult.error;
      if (highlightResult.error) throw highlightResult.error;
      const loadedHighlights = (highlightResult.data ?? []) as Highlight[];
      setStories((storyResult.data ?? []) as Story[]);
      setHighlights(loadedHighlights);
      const ids = loadedHighlights.map((item) => item.id);
      if (!ids.length) { setItems([]); return; }
      const { data, error } = await supabase.from("story_highlight_items")
        .select("id,highlight_id,media_path,media_type,caption,position")
        .eq("user_id", userId).in("highlight_id", ids).order("position", { ascending: true });
      if (error) throw error;
      const signed: Item[] = [];
      for (const item of data ?? []) {
        const { data: urlData, error: urlError } = await supabase.storage.from(HIGHLIGHT_BUCKET).createSignedUrl(item.media_path, 3600);
        if (!urlError && urlData?.signedUrl) signed.push({ ...item, media_type: item.media_type as "image" | "video", signedUrl: urlData.signedUrl });
      }
      setItems(signed);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Highlights could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => { void load(); }, [load]);

  const copyStory = async (story: Story, highlightId: string) => {
    const extension = story.media_path.split(".").pop()?.toLowerCase() || (story.media_type === "image" ? "jpg" : "mp4");
    const path = userId + "/" + highlightId + "/" + story.id + "." + extension;
    const { data: item, error: itemError } = await supabase.from("story_highlight_items").insert({
      highlight_id: highlightId, user_id: userId, media_path: path, media_type: story.media_type,
      caption: story.caption, duration_seconds: story.duration_seconds, position: 0,
    }).select("id").single();
    if (itemError || !item) throw itemError ?? new Error("The highlight item could not be created.");

    try {
      const { data: sourceUrl, error: sourceError } = await supabase.storage.from(STORY_BUCKET).createSignedUrl(story.media_path, 300);
      if (sourceError || !sourceUrl?.signedUrl) throw sourceError ?? new Error("The original story media is unavailable.");
      const response = await fetch(sourceUrl.signedUrl);
      if (!response.ok) throw new Error("CREOVA couldn't retrieve the original story media.");
      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength) throw new Error("The original story file is empty.");
      const { error: uploadError } = await supabase.storage.from(HIGHLIGHT_BUCKET).upload(path, bytes, {
        contentType: mimeForPath(story.media_path, story.media_type), cacheControl: "3600", upsert: false,
      });
      if (uploadError) throw uploadError;
    } catch (error) {
      await supabase.from("story_highlight_items").delete().eq("id", item.id).eq("user_id", userId);
      throw error;
    }
  };

  const createFromStory = async (story: Story) => {
    const cleanTitle = title.trim();
    if (!cleanTitle || cleanTitle.length > 30) { setNotice("Enter a highlight title between 1 and 30 characters."); return; }
    setBusy(story.id); setNotice("");
    const { data: highlight, error } = await supabase.from("story_highlights")
      .insert({ user_id: userId, title: cleanTitle, position: highlights.length })
      .select("id").single();
    if (error || !highlight) { setNotice(error?.message ?? "The highlight couldn't be created."); setBusy(null); return; }
    try {
      await copyStory(story, highlight.id);
      setTitle("");
      await load();
      setNotice("Highlight created.");
    } catch (copyError) {
      await supabase.from("story_highlights").delete().eq("id", highlight.id).eq("user_id", userId);
      setNotice(copyError instanceof Error ? copyError.message : "The story couldn't be added to the highlight.");
    } finally { setBusy(null); }
  };

  const addToHighlight = async (story: Story, highlight: Highlight) => {
    setBusy(story.id + ":" + highlight.id); setNotice("");
    try {
      const nextPosition = items.filter((item) => item.highlight_id === highlight.id).length;
      await copyStory(story, highlight.id);
      await supabase.from("story_highlight_items").update({ position: nextPosition })
        .eq("highlight_id", highlight.id).eq("media_path", userId + "/" + highlight.id + "/" + story.id + "." + (story.media_path.split(".").pop()?.toLowerCase() || (story.media_type === "image" ? "jpg" : "mp4")));
      await load();
      setNotice("Story added to " + highlight.title + ".");
    } catch (error) { setNotice(error instanceof Error ? error.message : "The story couldn't be added."); }
    finally { setBusy(null); }
  };

  const deleteHighlight = async (highlight: Highlight) => {
    if (busy) return;
    setBusy("delete:" + highlight.id);
    setNotice("");
    try {
      const entries = items.filter((item) => item.highlight_id === highlight.id);
      const paths = entries.map((item) => item.media_path);
      if (paths.length) {
        const { error: storageError } = await supabase.storage.from(HIGHLIGHT_BUCKET).remove(paths);
        if (storageError) throw storageError;
      }
      const { error: itemsError } = await supabase.from("story_highlight_items")
        .delete().eq("highlight_id", highlight.id).eq("user_id", userId);
      if (itemsError) throw itemsError;
      const { error: highlightError } = await supabase.from("story_highlights")
        .delete().eq("id", highlight.id).eq("user_id", userId);
      if (highlightError) throw highlightError;
      await load();
      setNotice("Highlight deleted.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The highlight couldn't be deleted.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.section}>
      <View style={styles.heading}><Text style={styles.headingText}>STORY HIGHLIGHTS</Text><Pressable onPress={() => void load()}><Text style={styles.refresh}>REFRESH</Text></Pressable></View>
      <Text style={styles.hint}>Keep selected stories on your profile after their 24-hour story window ends.</Text>
      {highlights.map((highlight) => {
        const entries = items.filter((item) => item.highlight_id === highlight.id);
        return <View key={highlight.id} style={styles.highlightCard}>
          <View style={styles.highlightHeading}>
            <Text style={styles.highlightTitle}>{highlight.title}</Text>
            <Pressable disabled={!!busy} onPress={() => void deleteHighlight(highlight)} style={styles.deleteButton}>
              <Text style={styles.deleteText}>{busy === "delete:" + highlight.id ? "DELETING…" : "DELETE"}</Text>
            </Pressable>
          </View>
          <View style={styles.itemRow}>
            {entries.map((item) => <View key={item.id} style={styles.item}>
              {item.media_type === "image" ? <Image source={{ uri: item.signedUrl }} style={styles.thumb} /> : <View style={styles.videoThumb}><Text style={styles.videoText}>VIDEO</Text></View>}
              <Text numberOfLines={1} style={styles.itemCaption}>{item.caption || (item.media_type === "video" ? "Video" : "Photo")}</Text>
            </View>)}
            {!entries.length ? <Text style={styles.hint}>No saved moments yet.</Text> : null}
          </View>
          {stories.length ? <View style={styles.addRow}>{stories.map((story) => <Pressable key={story.id} disabled={!!busy} onPress={() => void addToHighlight(story, highlight)} style={styles.addButton}>
            <Text style={styles.addText}>{busy === story.id + ":" + highlight.id ? "ADDING…" : "+ ADD STORY"}</Text>
          </Pressable>)}</View> : null}
        </View>;
      })}
      {stories.length ? <>
        <Text style={styles.subheading}>CREATE A HIGHLIGHT FROM A CURRENT STORY</Text>
        <TextInput value={title} onChangeText={setTitle} maxLength={30} placeholder="Highlight name (up to 30 characters)" placeholderTextColor="#71809A" style={styles.input} />
        {stories.map((story) => <View key={story.id} style={styles.storyRow}>
          <View style={styles.storyInfo}><Text style={styles.storyName}>{story.media_type === "video" ? "Video story" : "Photo story"}</Text><Text numberOfLines={1} style={styles.hint}>{story.caption || new Date(story.created_at).toLocaleDateString()}</Text></View>
          <Pressable disabled={!!busy || !title.trim()} onPress={() => void createFromStory(story)} style={[styles.createButton, (!title.trim() || !!busy) && styles.disabled]}>
            {busy === story.id ? <ActivityIndicator color="#FFFFFF" size="small" /> : <Text style={styles.createText}>CREATE</Text>}
          </Pressable>
        </View>)}
      </> : <Text style={styles.hint}>Share a story first, then save it here as a highlight.</Text>}
      {loading ? <ActivityIndicator color="#8CB8FF" /> : null}
      {notice ? <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 9, padding: 13, borderRadius: 14, backgroundColor: "#0D1322", borderWidth: 1, borderColor: "#26344D" },
  heading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  headingText: { color: "#8CB8FF", fontSize: 10, fontWeight: "900", letterSpacing: 1.3 },
  refresh: { color: "#B6D6FF", fontSize: 9, fontWeight: "900" },
  hint: { color: "#8291AA", fontSize: 10, lineHeight: 15 },
  highlightCard: { paddingVertical: 8, borderTopWidth: 1, borderTopColor: "#1A2235", gap: 7 },
  highlightHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  highlightTitle: { color: "#F4F7FF", fontSize: 12, fontWeight: "800", flex: 1 },
  deleteButton: { paddingHorizontal: 9, paddingVertical: 6, borderWidth: 1, borderColor: "#553744", borderRadius: 8 },
  deleteText: { color: "#E5A9B7", fontSize: 8, fontWeight: "900" },
  itemRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  item: { width: 66, gap: 3 },
  thumb: { width: 62, height: 62, borderRadius: 10, backgroundColor: "#17243A" },
  videoThumb: { width: 62, height: 62, borderRadius: 10, backgroundColor: "#17243A", alignItems: "center", justifyContent: "center" },
  videoText: { color: "#B6D6FF", fontSize: 9, fontWeight: "900" },
  itemCaption: { color: "#8291AA", fontSize: 8 },
  addRow: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
  addButton: { paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: "#315B89" },
  addText: { color: "#B6D6FF", fontSize: 8, fontWeight: "900" },
  subheading: { color: "#AFC7EA", fontSize: 9, fontWeight: "900", letterSpacing: 0.7, marginTop: 5 },
  input: { minHeight: 40, borderWidth: 1, borderColor: "#26344D", borderRadius: 9, paddingHorizontal: 10, color: "#F4F7FF", fontSize: 11 },
  storyRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  storyInfo: { flex: 1 },
  storyName: { color: "#F4F7FF", fontSize: 10, fontWeight: "800" },
  createButton: { minWidth: 66, minHeight: 34, alignItems: "center", justifyContent: "center", backgroundColor: "#244F91", borderRadius: 8, paddingHorizontal: 9 },
  createText: { color: "#FFFFFF", fontSize: 8, fontWeight: "900" },
  disabled: { opacity: 0.4 },
  notice: { color: "#9FC2F6", fontSize: 10, lineHeight: 15 },
});
