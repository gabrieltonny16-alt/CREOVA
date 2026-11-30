import React, { useCallback, useEffect, useState } from "react";
import * as ImagePicker from "expo-image-picker";
import { ActivityIndicator, FlatList, Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { VideoView, useVideoPlayer } from "expo-video";
import { supabase } from "../../lib/supabase";

type Story = { id:string; user_id:string; media_path:string; media_type:"image"|"video"; caption:string; visibility:"public"|"followers"; created_at:string; expires_at:string; duration_seconds:number|null; signedUrl:string; username:string; display_name:string; avatar_url:string|null };
type Props = { userId:string|null; onClose:()=>void; onSignIn:()=>void };
const BUCKET="creova-stories", MAX_BYTES=50*1024*1024;
const ALLOWED=new Set(["image/jpeg","image/png","image/webp","video/mp4","video/quicktime","video/webm"]);
function mimeFor(asset:ImagePicker.ImagePickerAsset):string|null {
 if(asset.mimeType&&ALLOWED.has(asset.mimeType))return asset.mimeType;
 const n=(asset.fileName??asset.uri).toLowerCase();
 if(/\.jpe?g$/.test(n))return "image/jpeg"; if(/\.png$/.test(n))return "image/png"; if(/\.webp$/.test(n))return "image/webp";
 if(/\.mp4$/.test(n))return "video/mp4"; if(/\.(mov|qt)$/.test(n))return "video/quicktime"; if(/\.webm$/.test(n))return "video/webm";
 return null;
}
function extension(m:string){return ({"image/jpeg":"jpg","image/png":"png","image/webp":"webp","video/mp4":"mp4","video/quicktime":"mov","video/webm":"webm"} as Record<string,string>)[m]??"bin";}
function StoryVideo({uri}:{uri:string}){const player=useVideoPlayer(uri,p=>{p.loop=true;});return <VideoView player={player} style={styles.media} nativeControls contentFit="contain"/>;}

export default function StoriesScreen({userId,onClose,onSignIn}:Props){
 const [stories,setStories]=useState<Story[]>([]),[loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false);
 const [selected,setSelected]=useState<ImagePicker.ImagePickerAsset|null>(null),[caption,setCaption]=useState(""),[visibility,setVisibility]=useState<"public"|"followers">("public");
 const [publishing,setPublishing]=useState(false),[notice,setNotice]=useState(""),[activeIndex,setActiveIndex]=useState<number|null>(null);
 const [reply,setReply]=useState(""),[replying,setReplying]=useState(false),[reacted,setReacted]=useState<Set<string>>(new Set());

 const loadStories=useCallback(async(refresh=false)=>{
  if(!userId){setStories([]);setLoading(false);return;}
  setLoading(!refresh);setRefreshing(refresh);setNotice("");
  try{
   const {data,error}=await supabase.from("stories").select("id,user_id,media_path,media_type,caption,visibility,created_at,expires_at,duration_seconds").gt("expires_at",new Date().toISOString()).order("created_at",{ascending:false}).limit(100);
   if(error)throw error;
   const rows=data??[],ids=[...new Set(rows.map(x=>x.user_id))];
   const {data:profiles,error:profileError}=ids.length?await supabase.from("profiles").select("id,username,display_name,avatar_url").in("id",ids):{data:[],error:null};
   if(profileError)throw profileError;
   const map=new Map((profiles??[]).map(p=>[p.id,p])),loaded:Story[]=[];
   for(const row of rows){const p=map.get(row.user_id);if(!p)continue;const {data:signed,error:signedError}=await supabase.storage.from(BUCKET).createSignedUrl(row.media_path,3600);if(signedError||!signed?.signedUrl)continue;
    loaded.push({...row,media_type:row.media_type as "image"|"video",visibility:row.visibility as "public"|"followers",signedUrl:signed.signedUrl,username:p.username,display_name:p.display_name,avatar_url:p.avatar_url});}
   setStories(loaded);
   const storyIds=loaded.map(x=>x.id);
   const {data:reactions}=storyIds.length?await supabase.from("story_reactions").select("story_id").eq("user_id",userId).in("story_id",storyIds):{data:[]};
   setReacted(new Set((reactions??[]).map(x=>x.story_id)));
  }catch(e){setNotice(e instanceof Error?e.message:"Stories couldn't be loaded.");}
  finally{setLoading(false);setRefreshing(false);}
 },[userId]);
 useEffect(()=>{void loadStories();},[loadStories]);

 const choose=async()=>{
  const permission=await ImagePicker.requestMediaLibraryPermissionsAsync();
  if(!permission.granted){setNotice("Allow photo library access to choose a story.");return;}
  const result=await ImagePicker.launchImageLibraryAsync({mediaTypes:["images","videos"],allowsEditing:false,quality:.85,videoMaxDuration:30});
  if(result.canceled||!result.assets[0])return;
  const asset=result.assets[0],mime=mimeFor(asset);
  if(!mime){setNotice("Choose a JPG, PNG, WebP, MP4, MOV or WebM file.");return;}
  if(asset.fileSize&&asset.fileSize>MAX_BYTES){setNotice("Stories must be 50 MB or smaller.");return;}
  if(mime.startsWith("video/")&&asset.duration&&asset.duration>30000){setNotice("Story videos can be up to 30 seconds.");return;}
  setSelected(asset);setNotice("");
 };
 const publish=async()=>{
  if(!userId||!selected||publishing)return;
  const mime=mimeFor(selected);if(!mime)return;setPublishing(true);setNotice("");
  const storyId="xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c=>{const r=Math.random()*16|0;return (c==="x"?r:(r&3|8)).toString(16);});
  const path=userId+"/"+storyId+"/"+storyId+"."+extension(mime);
  const {data:row,error:insertError}=await supabase.from("stories").insert({id:storyId,user_id:userId,media_path:path,media_type:mime.startsWith("video/")?"video":"image",caption:caption.trim(),visibility,duration_seconds:selected.duration?selected.duration/1000:null}).select("id").single();
  if(insertError||!row){setNotice(insertError?.message??"Your story couldn't be created.");setPublishing(false);return;}
  try{
   const response=await fetch(selected.uri);if(!response.ok)throw new Error("CREOVA couldn't read the selected file.");
   const bytes=await response.arrayBuffer();if(!bytes.byteLength||bytes.byteLength>MAX_BYTES)throw new Error("Story media must be larger than 0 bytes and no larger than 50 MB.");
   const {error}=await supabase.storage.from(BUCKET).upload(path,bytes,{contentType:mime,cacheControl:"3600",upsert:false});if(error)throw error;
   setSelected(null);setCaption("");await loadStories(true);setNotice("Your story is live for 24 hours.");
  }catch(e){await supabase.storage.from(BUCKET).remove([path]);await supabase.from("stories").delete().eq("id",row.id).eq("user_id",userId);setNotice(e instanceof Error?e.message:"Your story couldn't be uploaded.");}
  finally{setPublishing(false);}
 };
 const react=async(story:Story,emoji:string)=>{
  if(!userId||story.user_id===userId)return;
  if(reacted.has(story.id)){const {error}=await supabase.from("story_reactions").delete().eq("story_id",story.id).eq("user_id",userId);if(error)setNotice(error.message);else setReacted(prev=>{const n=new Set(prev);n.delete(story.id);return n;});return;}
  const {error}=await supabase.from("story_reactions").insert({story_id:story.id,user_id:userId,reaction:emoji});
  if(error)setNotice(error.message);else setReacted(prev=>new Set(prev).add(story.id));
 };
 const sendReply=async(story:Story)=>{
  const body=reply.trim();if(!userId||!body||replying)return;setReplying(true);
  const {error}=await supabase.from("story_replies").insert({story_id:story.id,sender_id:userId,body});
  if(error)setNotice(error.message);else{setReply("");setNotice("Reply sent.");}setReplying(false);
 };
 const removeStory=async(story:Story)=>{
  const {error:storageError}=await supabase.storage.from(BUCKET).remove([story.media_path]);if(storageError){setNotice(storageError.message);return;}
  const {error}=await supabase.from("stories").delete().eq("id",story.id).eq("user_id",userId);
  if(error)setNotice(error.message);else{setActiveIndex(null);await loadStories(true);}
 };
 const active=activeIndex===null?null:stories[activeIndex]??null;
 if(!userId)return <View style={styles.guest}><Text style={styles.eyebrow}>CREOVA STORIES</Text><Text style={styles.title}>Stories bring moments to life.</Text><Text style={styles.subtle}>Sign in to watch, share and react to stories.</Text><Pressable onPress={onSignIn} style={styles.primary}><Text style={styles.primaryText}>SIGN IN</Text></Pressable></View>;
 return <View style={styles.screen}>
  <View style={styles.header}><Pressable onPress={active?()=>setActiveIndex(null):onClose}><Text style={styles.link}>‹ {active?"STORIES":"HOME"}</Text></Pressable><Text style={styles.headerTitle}>STORIES</Text><Pressable onPress={()=>void loadStories(true)}><Text style={styles.link}>REFRESH</Text></Pressable></View>
  {notice?<Text accessibilityRole="alert" style={styles.notice}>{notice}</Text>:null}
  {active?<View style={styles.viewer}>
   <View style={styles.authorRow}><View style={styles.avatar}><Text style={styles.avatarText}>{active.display_name.slice(0,1).toUpperCase()}</Text></View><View style={{flex:1}}><Text style={styles.author}>{active.display_name}</Text><Text style={styles.subtle}>@{active.username} · {new Date(active.created_at).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}</Text></View>{active.user_id===userId?<Pressable onPress={()=>void removeStory(active)}><Text style={styles.delete}>DELETE</Text></Pressable>:null}</View>
   {active.media_type==="video"?<StoryVideo uri={active.signedUrl}/>:<Image source={{uri:active.signedUrl}} resizeMode="contain" style={styles.media}/>}
   {active.caption?<Text style={styles.caption}>{active.caption}</Text>:null}
   <View style={styles.nav}><Pressable disabled={activeIndex===0} onPress={()=>setActiveIndex(i=>i===null?null:Math.max(0,i-1))}><Text style={[styles.link,activeIndex===0&&styles.dim]}>‹ PREVIOUS</Text></Pressable><Text style={styles.subtle}>{(activeIndex??0)+1} / {stories.length}</Text><Pressable disabled={(activeIndex??0)>=stories.length-1} onPress={()=>setActiveIndex(i=>i===null?null:Math.min(stories.length-1,i+1))}><Text style={[styles.link,(activeIndex??0)>=stories.length-1&&styles.dim]}>NEXT ›</Text></Pressable></View>
   {active.user_id!==userId?<View style={styles.reactions}>{["❤️","😂","😮","🔥"].map(e=><Pressable key={e} onPress={()=>void react(active,e)} style={[styles.reaction,reacted.has(active.id)&&styles.reacted]}><Text style={styles.emoji}>{e}</Text></Pressable>)}</View>:null}
   {active.user_id!==userId?<View style={styles.replyRow}><TextInput value={reply} onChangeText={setReply} placeholder="Reply to this story…" placeholderTextColor="#71809A" maxLength={1000} style={styles.replyInput}/><Pressable disabled={!reply.trim()||replying} onPress={()=>void sendReply(active)} style={styles.send}><Text style={styles.sendText}>{replying?"…":"SEND"}</Text></Pressable></View>:null}
  </View>:<FlatList data={stories} keyExtractor={x=>x.id} refreshing={refreshing} onRefresh={()=>void loadStories(true)} contentContainerStyle={styles.list}
   ListHeaderComponent={<View style={styles.createCard}><Text style={styles.section}>YOUR STORY</Text>
    <Text style={styles.subtle}>{selected?(selected.fileName??"Media selected")+" · ready to publish":"Share a photo or video up to 60 seconds. Stories expire after 24 hours."}</Text>
    <TextInput value={caption} onChangeText={setCaption} placeholder="Add a caption (optional)" placeholderTextColor="#71809A" maxLength={500} style={styles.captionInput}/>
    <View style={styles.visibility}>{(["public","followers"] as const).map(v=><Pressable key={v} onPress={()=>setVisibility(v)} style={[styles.visibilityOption,visibility===v&&styles.visibilitySelected]}><Text style={styles.visibilityText}>{v==="public"?"PUBLIC":"FOLLOWERS"}</Text></Pressable>)}</View>
    <View style={styles.actions}><Pressable onPress={()=>void choose()} style={styles.secondary}><Text style={styles.secondaryText}>{selected?"CHANGE MEDIA":"＋ CHOOSE MEDIA"}</Text></Pressable><Pressable disabled={!selected||publishing} onPress={()=>void publish()} style={[styles.primary,(!selected||publishing)&&styles.dim]}>{publishing?<ActivityIndicator color="#FFFFFF"/>:<Text style={styles.primaryText}>SHARE STORY</Text>}</Pressable></View>
   </View>}
   ListEmptyComponent={loading?<ActivityIndicator color="#8CB8FF"/>:<Text style={styles.subtle}>No active stories yet. Share the first moment.</Text>}
   renderItem={({item,index})=><Pressable onPress={()=>setActiveIndex(index)} style={styles.storyRow}><View style={styles.storyAvatar}><Text style={styles.avatarText}>{item.display_name.slice(0,1).toUpperCase()}</Text></View><View style={{flex:1}}><Text style={styles.author}>{item.display_name}{item.user_id===userId?" · YOU":""}</Text><Text numberOfLines={1} style={styles.subtle}>{item.caption||(item.media_type==="video"?"Video story":"Photo story")}</Text></View><Text style={styles.time}>{Math.max(1,Math.ceil((new Date(item.expires_at).getTime()-Date.now())/3600000))}h left ›</Text></Pressable>}
  />}
 </View>;
}
const styles=StyleSheet.create({
 screen:{flex:1,backgroundColor:"#070A12"},guest:{flex:1,justifyContent:"center",padding:24,backgroundColor:"#070A12",gap:12},header:{height:48,paddingHorizontal:14,flexDirection:"row",alignItems:"center",justifyContent:"space-between",borderBottomWidth:1,borderBottomColor:"#1A2235"},
 link:{color:"#8CB8FF",fontSize:10,fontWeight:"900"},headerTitle:{color:"#F4F7FF",fontSize:11,fontWeight:"900",letterSpacing:2},eyebrow:{color:"#6E9FFF",fontSize:10,fontWeight:"900",letterSpacing:2},title:{color:"#F4F7FF",fontSize:24,fontWeight:"900"},subtle:{color:"#8B9AB4",fontSize:10,lineHeight:16},notice:{color:"#F0B7A8",fontSize:10,paddingHorizontal:14,paddingVertical:6},
 list:{padding:13},createCard:{padding:13,backgroundColor:"#0D1322",borderWidth:1,borderColor:"#26344D",borderRadius:14,gap:9,marginBottom:10},section:{color:"#8CB8FF",fontSize:10,fontWeight:"900",letterSpacing:1.4},captionInput:{minHeight:38,borderWidth:1,borderColor:"#26344D",borderRadius:9,paddingHorizontal:10,color:"#F4F7FF",fontSize:11},visibility:{flexDirection:"row",gap:7},visibilityOption:{paddingHorizontal:12,paddingVertical:7,borderRadius:16,borderWidth:1,borderColor:"#26344D"},visibilitySelected:{backgroundColor:"#17345D",borderColor:"#477CC9"},visibilityText:{color:"#B6D6FF",fontSize:9,fontWeight:"900"},actions:{flexDirection:"row",gap:8},secondary:{flex:1,minHeight:40,borderWidth:1,borderColor:"#315B89",borderRadius:10,alignItems:"center",justifyContent:"center"},secondaryText:{color:"#B6D6FF",fontSize:9,fontWeight:"900"},primary:{flex:1,minHeight:40,backgroundColor:"#244F91",borderRadius:10,alignItems:"center",justifyContent:"center",paddingHorizontal:10},primaryText:{color:"#FFFFFF",fontSize:9,fontWeight:"900",letterSpacing:.6},dim:{opacity:.4},
 storyRow:{flexDirection:"row",alignItems:"center",gap:11,paddingVertical:11,borderBottomWidth:1,borderBottomColor:"#1A2235"},storyAvatar:{width:44,height:44,borderRadius:22,borderWidth:2,borderColor:"#477CC9",backgroundColor:"#1C355C",alignItems:"center",justifyContent:"center"},avatar:{width:34,height:34,borderRadius:17,backgroundColor:"#1C355C",alignItems:"center",justifyContent:"center"},avatarText:{color:"#D7E7FF",fontSize:14,fontWeight:"900"},author:{color:"#F4F7FF",fontSize:12,fontWeight:"800"},delete:{color:"#F0A2A8",fontSize:9,fontWeight:"900"},time:{color:"#8CB8FF",fontSize:9},
 viewer:{flex:1,padding:12,gap:10},authorRow:{flexDirection:"row",alignItems:"center",gap:9},media:{width:"100%",flex:1,minHeight:200,backgroundColor:"#000000",borderRadius:12},caption:{color:"#F4F7FF",fontSize:12,lineHeight:18},nav:{flexDirection:"row",justifyContent:"space-between",alignItems:"center"},reactions:{flexDirection:"row",gap:10,justifyContent:"center"},reaction:{width:42,height:38,borderRadius:18,backgroundColor:"#111B2B",alignItems:"center",justifyContent:"center"},reacted:{borderWidth:1,borderColor:"#477CC9"},emoji:{fontSize:19},replyRow:{flexDirection:"row",gap:8},replyInput:{flex:1,minHeight:40,borderWidth:1,borderColor:"#26344D",borderRadius:10,paddingHorizontal:11,color:"#F4F7FF",fontSize:11},send:{minWidth:54,alignItems:"center",justifyContent:"center",borderRadius:10,backgroundColor:"#244F91"},sendText:{color:"#FFFFFF",fontSize:9,fontWeight:"900"}
});
