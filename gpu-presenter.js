/* One streaming texture, with RGB and alpha side by side. No decoded frame cache. */
class GPUVideoPresenter {
  constructor(host, video) {
    this.video = video;
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-label', 'Animation');
    const gl = this.gl = this.canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
    if (!gl) throw new Error('GPU rendering is unavailable.');
    const shader = (type, source) => {
      const value = gl.createShader(type); gl.shaderSource(value, source); gl.compileShader(value);
      if (!gl.getShaderParameter(value, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(value));
      return value;
    };
    this.program = gl.createProgram();
    const vertex = shader(gl.VERTEX_SHADER, 'attribute vec2 p;varying vec2 uv;void main(){uv=vec2((p.x+1.0)*0.5,(1.0-p.y)*0.5);gl_Position=vec4(p,0,1);}');
    const fragment = shader(gl.FRAGMENT_SHADER, `precision highp float;
      uniform sampler2D image; uniform vec2 sourceSize; uniform float sharpen; varying vec2 uv;
      vec4 samplePixel(vec2 p) {
        p=clamp(p,0.5/sourceSize,1.0-0.5/sourceSize);
        vec3 rgb=texture2D(image,vec2(p.x*0.5,p.y)).rgb;
        float a=texture2D(image,vec2(0.5+p.x*0.5,p.y)).r;
        return vec4(rgb*a,a);
      }
      void main(){
        vec2 stepSize=1.0/sourceSize;vec4 c=samplePixel(uv);
        vec4 n=samplePixel(uv+vec2(stepSize.x,0));vec4 s=samplePixel(uv-vec2(stepSize.x,0));
        vec4 e=samplePixel(uv+vec2(0,stepSize.y));vec4 w=samplePixel(uv-vec2(0,stepSize.y));
        // Mild bounded sharpening only while enlarging; premultiplied alpha avoids fringes.
        vec3 rgb=clamp(c.rgb+sharpen*(c.rgb-(n.rgb+s.rgb+e.rgb+w.rgb)*0.25),0.0,c.a);
        gl_FragColor=vec4(rgb,c.a);
      }`);
    gl.attachShader(this.program, vertex); gl.attachShader(this.program, fragment); gl.linkProgram(this.program);
    gl.deleteShader(vertex); gl.deleteShader(fragment);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error('Could not initialise GPU scaling.');
    gl.useProgram(this.program);
    this.buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
    const position=gl.getAttribLocation(this.program,'p');gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
    this.texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,this.texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    this.sourceLocation=gl.getUniformLocation(this.program,'sourceSize');this.sharpLocation=gl.getUniformLocation(this.program,'sharpen');
    host.append(this.canvas);this.observer=new ResizeObserver(()=>this.draw());this.observer.observe(host);
  }
  draw() {
    const v=this.video,gl=this.gl;if(v.readyState<2||gl.isContextLost())return;
    const width=v.videoWidth/2,height=v.videoHeight;
    const bounds=this.canvas.parentElement.getBoundingClientRect(),ratio=window.devicePixelRatio||1;
    const scale=Math.min(bounds.width*ratio/width,bounds.height*ratio/height);
    const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
    if(this.canvas.width!==w||this.canvas.height!==h){this.canvas.width=w;this.canvas.height=h;}
    gl.viewport(0,0,w,h);gl.useProgram(this.program);gl.bindTexture(gl.TEXTURE_2D,this.texture);
    if(this.textureWidth!==v.videoWidth||this.textureHeight!==v.videoHeight){
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,v.videoWidth,v.videoHeight,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      this.textureWidth=v.videoWidth;this.textureHeight=v.videoHeight;
    }
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,v);
    gl.uniform2f(this.sourceLocation,width,height);gl.uniform1f(this.sharpLocation,scale>1?.45:0);
    gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
  }
  destroy(){this.observer.disconnect();this.gl.deleteTexture(this.texture);this.gl.deleteBuffer(this.buffer);this.gl.deleteProgram(this.program);this.gl.getExtension('WEBGL_lose_context')?.loseContext();this.canvas.remove();}
}
globalThis.GPUVideoPresenter=GPUVideoPresenter;
