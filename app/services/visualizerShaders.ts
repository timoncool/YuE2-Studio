/** Original audio-reactive WebGL2 shader bank. One analyser, one fullscreen triangle. */
export const SHADER_LOOKS = ['Matrix rain', 'Aurora', 'Plasma', 'Starfield', 'Neon grid', 'Kaleidoscope', 'Pulse rings', 'Liquid vortex', 'Electric waves', 'Cosmic tunnel'] as const;
export type ShaderLook = typeof SHADER_LOOKS[number];
export const isShaderLook = (value: unknown): value is ShaderLook => SHADER_LOOKS.includes(value as ShaderLook);

const VERTEX = `#version 300 es
void main(){ vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2)); gl_Position=vec4(p*2.0-1.0,0.0,1.0); }`;
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform float time;
uniform vec3 audio;
uniform int mode;
uniform sampler2D noteAtlas;
uniform float rainClock;
out vec4 fragColor;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
vec3 palette(float x){return .5+.5*cos(6.28318*(x+vec3(0.,.33,.67)));}
vec3 noteRain(vec2 pixel, float depth, float seed, float clock, vec3 energy){
 float size=mix(15.,39.,depth)*clamp(resolution.y/720.,.65,1.5);
 vec2 q=pixel/vec2(size*.82,size);
 q.x+=seed*17.37;
 float column=floor(q.x);
 float phase=hash(vec2(column,seed+9.));
 float speed=mix(2.5,7.8,depth)*mix(.65,1.65,phase);
 q.y+=clock*speed+phase*151.;
 float row=floor(q.y);
 float streamLength=mix(9.,25.,hash(vec2(column,seed+14.)));
 float cycle=mod(row+phase*61.,streamLength+5.);
 float tail=pow(max(0.,1.-cycle/streamLength),2.1);
 float head=1.-smoothstep(0.,2.,cycle);
 float id=floor(hash(vec2(column+seed*31.,row))*8.);
 vec2 local=fract(q);
 // Small inset keeps linear filtering away from adjacent glyphs in the atlas.
 vec2 tile=clamp((local-.5)*1.12+.5,0.,1.);
 vec2 atlas=vec2((id+mix(.015,.985,tile.x))/8.,mix(.015,.985,tile.y));
 vec4 ink=texture(noteAtlas,atlas);
 float body=smoothstep(.20,.74,ink.a);
 float glow=ink.a*(1.-body*.45);
 float sparkle=.8+.2*sin(row*.7+clock*2.+phase*6.28);
 vec3 green=mix(vec3(.015,.25,.09),vec3(.055,1.,.30),depth);
 vec3 leading=vec3(.78,1.,.87);
 return (green*(body+glow*.55)+leading*body*head*1.25)*tail*sparkle*(.55+energy.x*.65+energy.z*.25)*mix(.25,.95,depth);
}
void main(){
 vec2 uv=gl_FragCoord.xy/resolution, p=(gl_FragCoord.xy-.5*resolution)/resolution.y;
 float t=time, b=audio.x, m=audio.y, h=audio.z, r=length(p), a=atan(p.y,p.x);
 vec3 col=vec3(0.);
 if(mode==0){
   // Three falling layers: distant streams, midground, bright foreground.
   vec2 px=gl_FragCoord.xy;
   float vignette=pow(clamp(1.-length((uv-.5)*vec2(1.1,.8)),0.,1.),.7);
   col=vec3(.002,.012,.006)+vec3(.008,.055,.02)*exp(-r*3.)*(.35+b);
   col+=noteRain(px,.1,2.,rainClock,audio)*.48;
   col+=noteRain(px,.52,5.,rainClock,audio)*.78;
   col+=noteRain(px,.94,9.,rainClock,audio);
   col*=vignette*(.94+.06*sin(px.y*1.7));
 }else if(mode==1){
   for(int i=0;i<5;i++){float k=float(i);float y=.13*sin(p.x*4.+t*.35+k)+.09*sin(p.x*10.-t*.25+k*2.)+k*.085-.17;
     float glow=exp(-abs(p.y-y)*(13.+k*3.));col+=palette(.37+k*.08+t*.018)*glow*(.15+b*.5);}
 }else if(mode==2){
   float v=sin(p.x*12.+t)+sin(p.y*10.-t*.8)+sin(length(p+vec2(sin(t*.4),cos(t*.3))*.2)*22.-t*2.);
   col=palette(v*.17+t*.07)*(.3+.7*b);
 }else if(mode==3){
   for(int i=0;i<3;i++){float z=fract(t*(.09+b*.025)+float(i)/3.);vec2 q=p*(5.+z*25.);vec2 id=floor(q);float star=exp(-length(fract(q)-vec2(hash(id),hash(id+4.)))*45.);
     col+=palette(hash(id)*.4+.5)*star*(1.-z)*1.7;}
   col+=palette(a*.15+t*.025)*exp(-r*4.)*.22*(1.+m);
 }else if(mode==4){
   float y=max(.035,abs(p.y+.08));vec2 q=vec2(p.x/y,1./y+t*(1.+b*2.));vec2 f=abs(fract(q)-.5);
   float line=1.-smoothstep(.018,.065,min(f.x,f.y));col=palette(.82+p.y*.25)*line*exp(-y*1.8)*(.4+b);
   col+=vec3(.3,.04,.25)*exp(-abs(p.y+.08)*35.);
 }else if(mode==5){
   float angle=abs(mod(a+t*.13,1.0472)-.5236);vec2 q=vec2(cos(angle),sin(angle))*r;
   float v=sin(q.x*24.-t*1.3)*cos(q.y*32.+t*.9);col=palette(v*.3+r*.5+t*.04)*pow(abs(v),.6)*(.45+b*.55);
 }else if(mode==6){
   float wave=abs(sin(r*(30.+b*9.)-t*3.+sin(a*8.+t)*m));
   col=palette(r*.5-t*.08)*exp(-wave*13.)*(.5+b)*exp(-r*.8);
 }else if(mode==7){
   float v=sin(a*6.+12.*r-t*1.4+sin(r*16.-t)*2.);col=palette(v*.2+r*.4+t*.025)*(.25+.75*abs(v))*(.45+b*.55);
 }else if(mode==8){
   for(int i=0;i<7;i++){float k=float(i);float y=sin(p.x*(5.+k)+t*(.6+k*.07)+k)*(.04+b*.11)+k*.06-.18;
      col+=palette(k*.13+t*.025)*exp(-abs(p.y-y)*110.)*(.35+m);}
 }else{
   float z=1./max(.035,r), spiral=a*3.+z*.8+t*1.7;float v=abs(sin(spiral)*cos(z*2.-t*3.));
   col=palette(z*.06+t*.04)*pow(v,3.)*min(1.,r*8.)*(.5+b);
 }
 fragColor=vec4(clamp(col*(.9+h*.3),0.,1.),1.);
}`;

/** Draw actual music notation without depending on installed notation fonts.
 * The texture includes anti-aliased note heads, stems, flags and beams. */
function createNoteAtlas(): HTMLCanvasElement {
  const atlas=document.createElement('canvas');
  atlas.width=8*80; atlas.height=80;
  const c=atlas.getContext('2d');
  if (!c) throw new Error('Could not draw musical note atlas.');
  for(let index=0;index<8;index++){
    c.save();
    c.translate(index*80,0);
    c.fillStyle='#fff'; c.strokeStyle='#fff'; c.lineWidth=4;
    c.lineCap='round'; c.lineJoin='round'; c.shadowColor='#ffffffaa'; c.shadowBlur=7;
    const head=(x:number,y:number,hollow=false)=>{
      c.beginPath(); c.ellipse(x,y,10,7,-.38,0,Math.PI*2);
      if(hollow)c.stroke(); else c.fill();
    };
    const stem=(x:number,y:number,top:number)=>{
      c.beginPath(); c.moveTo(x,y); c.lineTo(x,top); c.stroke();
    };
    const flag=(x:number,y:number)=>{
      c.beginPath(); c.moveTo(x,y); c.bezierCurveTo(x+2,y+8,x+19,y+7,x+15,y+22);
      c.bezierCurveTo(x+11,y+13,x+3,y+17,x,y+9); c.fill();
    };
    if(index===6){
      // Sharp sign.
      c.lineWidth=4; stem(29,61,19); stem(46,57,15);
      c.lineWidth=5; c.beginPath(); c.moveTo(20,36);c.lineTo(55,27);c.moveTo(20,49);c.lineTo(55,40);c.stroke();
    }else if(index===7){
      // Whole note.
      c.lineWidth=4; c.beginPath();c.ellipse(40,43,16,10,0,0,Math.PI*2);c.stroke();
    }else if(index===3||index===4){
      head(20,58);head(51,51);stem(29,56,21);stem(60,49,14);
      c.lineWidth=7;c.beginPath();c.moveTo(29,22);c.lineTo(60,15);c.stroke();
      if(index===4){c.beginPath();c.moveTo(29,33);c.lineTo(60,26);c.stroke();}
    }else{
      head(31,58,index===5);stem(40,56,17);
      if(index===1||index===2)flag(40,17);
      if(index===2)flag(40,29);
    }
    c.restore();
  }
  return atlas;
}

export function createShaderVisualizer(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!context) throw new Error('WebGL2 is unavailable for the shader bank.');
  const gl: WebGL2RenderingContext = context;
  const compile = (kind: number, source: string) => {
    const shader = gl.createShader(kind);
    if (!shader) throw new Error('Could not create visualizer shader.');
    gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const detail = gl.getShaderInfoLog(shader); gl.deleteShader(shader); throw new Error(detail || 'Shader compile failed.');
    }
    return shader;
  };
  const vert = compile(gl.VERTEX_SHADER, VERTEX);
  let frag: WebGLShader;
  try { frag = compile(gl.FRAGMENT_SHADER, FRAGMENT); } catch (e) { gl.deleteShader(vert); throw e; }
  const program = gl.createProgram();
  if (!program) { gl.deleteShader(vert); gl.deleteShader(frag); throw new Error('Could not create visualizer program.'); }
  gl.attachShader(program, vert); gl.attachShader(program, frag); gl.linkProgram(program);
  gl.deleteShader(vert); gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const detail=gl.getProgramInfoLog(program); gl.deleteProgram(program); throw new Error(detail || 'Shader link failed.');
  }
  const vao=gl.createVertexArray();
  gl.bindVertexArray(vao); gl.useProgram(program);
  const resolution=gl.getUniformLocation(program,'resolution'), time=gl.getUniformLocation(program,'time'), audio=gl.getUniformLocation(program,'audio'), mode=gl.getUniformLocation(program,'mode');
  const rainClock=gl.getUniformLocation(program,'rainClock');
  const atlas=gl.createTexture();
  if(!atlas){ gl.deleteVertexArray(vao); gl.deleteProgram(program); throw new Error('Could not allocate musical note texture.'); }
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D,atlas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,createNoteAtlas());
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.uniform1i(gl.getUniformLocation(program,'noteAtlas'),0);
  } catch(error) { gl.deleteTexture(atlas); gl.deleteVertexArray(vao); gl.deleteProgram(program); throw error; }
  let rainTime=0, previousTime=0;
  return {
    resize(width: number, height: number) {
      // Limit fill-rate cost on high-DPI or 4K screens.
      const scale=Math.min(1,1920/Math.max(1,width),1080/Math.max(1,height));
      canvas.width=Math.max(1,Math.round(width*scale)); canvas.height=Math.max(1,Math.round(height*scale));
      gl.viewport(0,0,canvas.width,canvas.height);
    },
    render(seconds: number, bins: Uint8Array, sampleRate: number, look: ShaderLook) {
      const band=(low: number, high: number) => {
        const start=Math.min(bins.length-1,Math.max(0,Math.floor(low*bins.length*2/sampleRate)));
        const end=Math.min(bins.length,Math.max(start+1,Math.ceil(high*bins.length*2/sampleRate)));
        let total=0; for(let i=start;i<end;i++) total+=bins[i]; return total/((end-start)*255);
      };
      gl.uniform2f(resolution,canvas.width,canvas.height);
      gl.uniform1f(time,seconds);
      const bass=band(35,180), mid=band(180,2500), high=band(2500,10000);
      rainTime+=Math.min(.1,Math.max(0,seconds-previousTime))*(.7+bass*.85+mid*.3);
      previousTime=seconds;
      gl.uniform1f(rainClock,rainTime);
      gl.uniform3f(audio,bass,mid,high);
      gl.uniform1i(mode,Math.max(0,SHADER_LOOKS.indexOf(look)));
      gl.drawArrays(gl.TRIANGLES,0,3);
    },
    destroy() { gl.deleteTexture(atlas); gl.deleteVertexArray(vao); gl.deleteProgram(program); }
  };
}
