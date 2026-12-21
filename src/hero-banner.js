import React,{useEffect,useRef,useState} from 'react';
const fallback={id:'welcome',headline:'Make your space extraordinary.',subtitle:'Discover thoughtful interiors, distinctive materials and design that feels like you.',buttonText:'Explore Catalogue',buttonLink:'/catalogue.html',imageUrl:'https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=2200&q=90'};
export function HeroBannerSlider({api,url}){
 const [slides,setSlides]=useState([fallback]),[active,setActive]=useState(0),startX=useRef(0);
 useEffect(()=>{let live=true;const refresh=()=>fetch(api+'/api/banners').then(r=>r.ok?r.json():Promise.reject()).then(d=>{if(live&&Array.isArray(d.slides)&&d.slides.length){setSlides(d.slides);setActive(0)}}).catch(()=>{});refresh();const poll=setInterval(refresh,15000);return()=>{live=false;clearInterval(poll)}},[api]);
 useEffect(()=>{if(slides.length<2)return;const timer=setInterval(()=>setActive(i=>(i+1)%slides.length),5000);return()=>clearInterval(timer)},[slides.length]);
 const go=href=>href?.startsWith('http')?href:url(href||'/catalogue.html');
 if(!slides.length)return null;
 return React.createElement('section',{className:'ig-hero-slider','aria-label':'Interior Galaxy featured banner',onTouchStart:e=>{startX.current=e.changedTouches[0].clientX},onTouchEnd:e=>{const delta=e.changedTouches[0].clientX-startX.current;if(Math.abs(delta)>45&&slides.length>1)setActive(i=>(i+(delta<0?1:-1)+slides.length)%slides.length)}},
 React.createElement('div',{className:'ig-hero-track',style:{transform:'translateX(-'+active*100+'%)'}},...slides.map(slide=>{const href=go(slide.buttonLink),external=slide.buttonLink?.startsWith('http');return React.createElement('article',{className:'ig-hero-slide',key:slide.id},React.createElement('a',{className:'ig-hero-image-link',href,target:external?'_blank':undefined,rel:external?'noreferrer':undefined,'aria-label':slide.buttonText||slide.headline||'Explore Interior Galaxy'},React.createElement('img',{src:slide.imageUrl||slide.imageDataUrl,alt:slide.headline||'Interior Galaxy banner',loading:'eager'}),React.createElement('span',{className:'ig-hero-link'},slide.buttonText||'Explore')))}))
 );
}
