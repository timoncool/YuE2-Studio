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
out vec4 fragColor;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
vec3 palette(float x){return .5+.5*cos(6.28318*(x+vec3(0.,.33,.67)));}
void main(){
 vec2 uv=gl_FragCoord.xy/resolution, p=(gl_FragCoord.xy-.5*resolution)/resolution.y;
 float t=time, b=audio.x, m=audio.y, h=audio.z, r=length(p), a=atan(p.y,p.x);
 vec3 col=vec3(0.);
 if(mode==0){
   vec2 cell=uv*vec2(max(20.,resolution.x/18.),max(12.,resolution.y/23.));
   float column=floor(cell.x), speed=.8+hash(vec2(column,4.))*1.7;
   float y=cell.y+t*speed*(3.+b*2.);
   float row=floor(y), seed=hash(vec2(column,row));
   vec2 glyph=floor(fract(vec2(cell.x,y))*vec2(5.,7.));
   float pixel=step(.46,hash(vec2(glyph.x+seed*41.,glyph.y+seed*91.)));
   float tail=pow(fract(row*.043+hash(vec2(column,7.))),4.);
   float edge=step(.09,fract(cell.x))*step(fract(cell.x),.91)*step(.09,fract(y))*step(fract(y),.91);
   col=vec3(.03,.93,.27)*pixel*tail*edge*(.65+b*.85)+vec3(.55,1.,.7)*pixel*pow(tail,9.)*edge;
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
      gl.uniform3f(audio,band(35,180),band(180,2500),band(2500,10000));
      gl.uniform1i(mode,Math.max(0,SHADER_LOOKS.indexOf(look)));
      gl.drawArrays(gl.TRIANGLES,0,3);
    },
    destroy() { gl.deleteVertexArray(vao); gl.deleteProgram(program); }
  };
}
