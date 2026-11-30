import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Dimensions, FlatList, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { VideoView, useVideoPlayer } from "expo-video";
import { supabase } from "../../lib/supabase";

type CountRow={count:number};
type Author={username:string;display_name:string;avatar_url:string|null};
type Reel={id:string;author_id:string;caption:string;created_at:string;author:Author|null;likes:CountRow[];comments:CountRow[];video:{id:string;object_path:string;duration_seconds:number|null;signedUrl:string}};
type Comment={id:string;body:string;created_at:string;author:{username:string;display_name:string}|null};
type Props={userId:string|null;onClose:()=>void;onSignIn:()=>void};

function ReelVideo({uri,active}:{uri:string;active:boolean}){
 const player=useVideoPlayer(uri,p=>{p.loop=true;p.muted=true;});
 useEffect(()=>{if(active)void player.play();else player.pause();},[active,player]);
 return <VideoView player={player} style={styles.video} contentFit="cover" nativeControls={false}/>;
}

export default function ReelsScreen({userId,onClose,onSignIn}:Props){
 const [reels,setReels]=useState<Reel[]>([]),[loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false);
 const [activeIndex,setActiveIndex]=useState(0),[pageHeight,setPageHeight]=useState(Math.max(320,Dimensions.get("window").height-130));
 const [liked,setLiked]=useState<Set<string>>(new Set()),[saved,setSaved]=useState<Set<string>>(new Set());
 const [notice,setNotice]=useState(""),[commentReel,setCommentReel]=useState<Reel|null>(null),[comments,setComments]=useState<Comment[]>([]);
 const [commentDraft,setCommentDraft]=useState(""),[sending,setSending]=useState(false);

 const loadReels=useCallback(async(refresh=false)=>{
  if(!userId){setReels([]);setLoading(false);return;}
  setLoading(!refresh);setRefreshing(refresh);setNotice("");
  try{
   const {data:mediaRows,error:mediaError}=await supabase.from("post_media").select("id,post_id,object_path,duration_seconds,position").eq("media_type","video").order("position",{ascending:true}).limit(150);
   if(mediaError)throw mediaError;
   const videos=mediaRows??[],postIds=[...new Set(videos.map(v=>v.post_id))];
   if(!postIds.length){setReels([]);setLiked(new Set());setSaved(new Set());return;}
   const {data:posts,error:postError}=await supabase.from("posts").select("id,author_id,caption,created_at,author:profiles!posts_author_id_fkey(username,display_name,avatar_url),likes:post_likes(count),comments:post_comments(count)").in("id",postIds).order("created_at",{ascending:false}).limit(100);
   if(postError)throw postError;
   const visiblePosts=(posts??[]) as unknown as Omit<Reel,"video">[];
   const visibleIds=new Set(visiblePosts.map(p=>p.id));
   const visibleVideos=videos.filter(v=>visibleIds.has(v.post_id));
   const paths=visibleVideos.map(v=>v.object_path);
   const {data:signedRows,error:signedError}=paths.length?await supabase.storage.from("creova-media").createSignedUrls(paths,3600):{data:[],error:null};
   if(signedError)throw signedError;
   const signedMap=new Map((signedRows??[]).map(row=>[row.path,row.signedUrl]));
   const videoByPost=new Map<string,Reel["video"]>();
   for(const video of visibleVideos){const url=signedMap.get(video.object_path);if(url&&!videoByPost.has(video.post_id))videoByPost.set(video.post_id,{id:video.id,object_path:video.object_path,duration_seconds:video.duration_seconds,signedUrl:url});}
   const loaded=visiblePosts.flatMap(post=>{const video=videoByPost.get(post.id);return video?[{...post,video}]:[];});
   setReels(loaded);setActiveIndex(0);
   const ids=loaded.map(r=>r.id);
   if(ids.length){
    const [likes,saves]=await Promise.all([
     supabase.from("post_likes").select("post_id").eq("user_id",userId).in("post_id",ids),
     supabase.from("post_saves").select("post_id").eq("user_id",userId).in("post_id",ids)
    ]);
    if(likes.error)throw likes.error;if(saves.error)throw saves.error;
    setLiked(new Set((likes.data??[]).map(x=>x.post_id)));setSaved(new Set((saves.data??[]).map(x=>x.post_id)));
   }else{setLiked(new Set());setSaved(new Set());}
  }catch(error){setNotice(error instanceof Error?error.message:"Reels couldn't be loaded.");}
  finally{setLoading(false);setRefreshing(false);}
 },[userId]);
 useEffect(()=>{void loadReels();},[loadReels]);

 const toggleLike=async(reel:Reel)=>{
  if(!userId)return;const had=liked.has(reel.id);
  setLiked(prev=>{const next=new Set(prev);had?next.delete(reel.id):next.add(reel.id);return next;});
  setReels(prev=>prev.map(item=>item.id===reel.id?{...item,likes:[{count:Math.max(0,(item.likes?.[0]?.count??0)+(had?-1:1))}]}:item));
  const result=had?await supabase.from("post_likes").delete().eq("post_id",reel.id).eq("user_id",userId):await supabase.from("post_likes").insert({post_id:reel.id,user_id:userId});
  if(result.error){setNotice(result.error.message);await loadReels(true);}
 };
 const toggleSave=async(reel:Reel)=>{
  if(!userId)return;const had=saved.has(reel.id);
  setSaved(prev=>{const next=new Set(prev);had?next.delete(reel.id):next.add(reel.id);return next;});
  const result=had?await supabase.from("post_saves").delete().eq("post_id",reel.id).eq("user_id",userId):await supabase.from("post_saves").insert({post_id:reel.id,user_id:userId});
  if(result.error){setNotice(result.error.message);await loadReels(true);}
 };
 const openComments=async(reel:Reel)=>{
  setCommentReel(reel);setComments([]);
  const {data,error}=await supabase.from("post_comments").select("id,body,created_at,author:profiles!post_comments_user_id_fkey(username,display_name)").eq("post_id",reel.id).order("created_at",{ascending:false}).limit(30);
  if(error)setNotice(error.message);else setComments((data??[]) as unknown as Comment[]);
 };
 const sendComment=async()=>{
  if(!userId||!commentReel||!commentDraft.trim()||sending)return;setSending(true);
  const {error}=await supabase.from("post_comments").insert({post_id:commentReel.id,user_id:userId,body:commentDraft.trim()});
  if(error)setNotice(error.message);else{setCommentDraft("");await openComments(commentReel);setReels(prev=>prev.map(r=>r.id===commentReel.id?{...r,comments:[{count:(r.comments?.[0]?.count??0)+1}]}:r));}
  setSending(false);
 };

 if(!userId)return <View style={styles.guest}><Text style={styles.eyebrow}>CREOVA REELS</Text><Text style={styles.title}>Discover videos from creators everywhere.</Text><Text style={styles.subtle}>Sign in to watch, like and save videos.</Text><Pressable onPress={onSignIn} style={styles.signIn}><Text style={styles.signInText}>SIGN IN</Text></Pressable></View>;
 return <View style={styles.screen}>
  <View style={styles.header}><Pressable onPress={onClose}><Text style={styles.headerAction}>‹ HOME</Text></Pressable><Text style={styles.headerTitle}>REELS</Text><Pressable onPress={()=>void loadReels(true)}><Text style={styles.headerAction}>REFRESH</Text></Pressable></View>
  {notice?<Text accessibilityRole="alert" style={styles.notice}>{notice}</Text>:null}
  {loading?<View style={styles.center}><ActivityIndicator color="#8CB8FF"/></View>:reels.length===0?<View style={styles.empty}><Text style={styles.title}>Your video feed starts here.</Text><Text style={styles.subtle}>Videos shared by creators will appear in this vertical feed.</Text></View>:
   <FlatList data={reels} keyExtractor={item=>item.id} pagingEnabled snapToInterval={pageHeight} decelerationRate="fast" showsVerticalScrollIndicator={false}
    onLayout={e=>setPageHeight(e.nativeEvent.layout.height)} onMomentumScrollEnd={e=>setActiveIndex(Math.max(0,Math.round(e.nativeEvent.contentOffset.y/pageHeight)))}
    refreshing={refreshing} onRefresh={()=>void loadReels(true)} getItemLayout={(_,index)=>({length:pageHeight,offset:pageHeight*index,index})}
    renderItem={({item,index})=><View style={[styles.reelPage,{height:pageHeight}]}>
     <ReelVideo uri={item.video.signedUrl} active={index===activeIndex}/>
     <View style={styles.shade}/>
     <View style={styles.reelInfo}><View style={styles.authorRow}>{item.author?.avatar_url?<Image source={{uri:item.author.avatar_url}} style={styles.avatar}/>:<View style={styles.avatarFallback}><Text style={styles.avatarText}>{(item.author?.display_name??"C").slice(0,1).toUpperCase()}</Text></View>}
      <Text style={styles.author}>@{item.author?.username??"creator"}</Text></View>
      {item.caption?<Text numberOfLines={4} style={styles.caption}>{item.caption}</Text>:null}
      {item.video.duration_seconds?<Text style={styles.duration}>{Math.round(item.video.duration_seconds)}s</Text>:null}
     </View>
     <View style={styles.actions}>
      <Pressable onPress={()=>void toggleLike(item)} style={styles.action}><Text style={[styles.actionGlyph,liked.has(item.id)&&styles.liked]}>♥</Text><Text style={styles.actionCount}>{item.likes?.[0]?.count??0}</Text></Pressable>
      <Pressable onPress={()=>void openComments(item)} style={styles.action}><Text style={styles.actionGlyph}>◯</Text><Text style={styles.actionCount}>{item.comments?.[0]?.count??0}</Text></Pressable>
      <Pressable onPress={()=>void toggleSave(item)} style={styles.action}><Text style={[styles.actionGlyph,saved.has(item.id)&&styles.saved]}>{saved.has(item.id)?"◆":"◇"}</Text><Text style={styles.actionCount}>SAVE</Text></Pressable>
     </View>
    </View>}
   />
  }
  {commentReel?<KeyboardAvoidingView behavior={Platform.OS==="ios"?"padding":undefined} style={styles.commentPanel}>
   <View style={styles.commentHeader}><Text style={styles.section}>COMMENTS</Text><Pressable onPress={()=>setCommentReel(null)}><Text style={styles.headerAction}>CLOSE ×</Text></Pressable></View>
   <ScrollView style={styles.commentList}>{comments.map(c=><View key={c.id} style={styles.comment}><Text style={styles.commentAuthor}>@{c.author?.username??"creator"}</Text><Text style={styles.commentBody}>{c.body}</Text></View>)}</ScrollView>
   <View style={styles.commentComposer}><TextInput value={commentDraft} onChangeText={setCommentDraft} placeholder="Add a comment…" placeholderTextColor="#71809A" maxLength={2000} style={styles.commentInput}/><Pressable disabled={!commentDraft.trim()||sending} onPress={()=>void sendComment()} style={styles.send}><Text style={styles.sendText}>{sending?"…":"SEND"}</Text></Pressable></View>
  </KeyboardAvoidingView>:null}
 </View>;
}
const styles=StyleSheet.create({
 screen:{flex:1,backgroundColor:"#070A12"},guest:{flex:1,justifyContent:"center",padding:24,gap:12,backgroundColor:"#070A12"},eyebrow:{color:"#6E9FFF",fontSize:10,fontWeight:"900",letterSpacing:2},title:{color:"#F4F7FF",fontSize:22,fontWeight:"900"},subtle:{color:"#A4B2CA",fontSize:11,lineHeight:17},signIn:{alignSelf:"flex-start",backgroundColor:"#244F91",paddingHorizontal:16,paddingVertical:11,borderRadius:10},signInText:{color:"#FFFFFF",fontSize:10,fontWeight:"900"},
 header:{height:44,paddingHorizontal:14,flexDirection:"row",alignItems:"center",justifyContent:"space-between",borderBottomWidth:1,borderBottomColor:"#1A2235"},headerAction:{color:"#8CB8FF",fontSize:10,fontWeight:"900"},headerTitle:{color:"#F4F7FF",fontSize:11,fontWeight:"900",letterSpacing:2},notice:{color:"#F0B7A8",fontSize:10,paddingHorizontal:12,paddingVertical:5},center:{flex:1,alignItems:"center",justifyContent:"center"},empty:{flex:1,alignItems:"center",justifyContent:"center",padding:24,gap:10},
 reelPage:{width:"100%",backgroundColor:"#000000",overflow:"hidden"},video:{...StyleSheet.absoluteFillObject,width:"100%",height:"100%"},shade:{...StyleSheet.absoluteFillObject,backgroundColor:"rgba(0,0,0,0.16)"},
 reelInfo:{position:"absolute",left:14,right:76,bottom:22,gap:8},authorRow:{flexDirection:"row",alignItems:"center",gap:8},avatar:{width:32,height:32,borderRadius:16},avatarFallback:{width:32,height:32,borderRadius:16,backgroundColor:"#1C355C",alignItems:"center",justifyContent:"center"},avatarText:{color:"#FFFFFF",fontSize:12,fontWeight:"900"},author:{color:"#FFFFFF",fontSize:12,fontWeight:"900"},caption:{color:"#FFFFFF",fontSize:12,lineHeight:17,textShadowColor:"#000000",textShadowRadius:4},duration:{color:"#D7E7FF",fontSize:9,fontWeight:"800"},
 actions:{position:"absolute",right:12,bottom:28,gap:18,alignItems:"center"},action:{alignItems:"center",gap:3},actionGlyph:{color:"#FFFFFF",fontSize:27,fontWeight:"900",textShadowColor:"#000000",textShadowRadius:4},liked:{color:"#FF8DA6"},saved:{color:"#8CB8FF"},actionCount:{color:"#FFFFFF",fontSize:9,fontWeight:"900"},
 commentPanel:{position:"absolute",left:0,right:0,bottom:0,height:"52%",backgroundColor:"#0D1322",borderTopLeftRadius:18,borderTopRightRadius:18,padding:12,gap:8},commentHeader:{flexDirection:"row",alignItems:"center",justifyContent:"space-between"},section:{color:"#8CB8FF",fontSize:10,fontWeight:"900",letterSpacing:1.3},commentList:{flex:1},comment:{paddingVertical:8,borderBottomWidth:1,borderBottomColor:"#1A2235"},commentAuthor:{color:"#B6D6FF",fontSize:10,fontWeight:"900"},commentBody:{color:"#E4EBF7",fontSize:11,marginTop:3},commentComposer:{flexDirection:"row",gap:8},commentInput:{flex:1,minHeight:40,borderWidth:1,borderColor:"#26344D",borderRadius:10,paddingHorizontal:10,color:"#FFFFFF",fontSize:11},send:{minWidth:54,alignItems:"center",justifyContent:"center",backgroundColor:"#244F91",borderRadius:10},sendText:{color:"#FFFFFF",fontSize:9,fontWeight:"900"}
});
