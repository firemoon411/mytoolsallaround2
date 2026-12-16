/**
 * 模块与功能注册表
 *
 * 新增功能时，在对应模块的 tools 数组里加一项：
 *   {
 *     id: 'video-compress',      // 唯一标识，会成为网址的一部分：#/video/video-compress
 *     name: '视频压缩',
 *     desc: '把视频压缩到更小体积',
 *     render(container) { ... }   // 在 container 里渲染这个功能的界面
 *   }
 *
 * 新增模块时，在 MODULES 数组里加一项即可，导航会自动出现。
 */
const MODULES = [
  {
    id: 'video',
    name: '视频处理',
    icon: '🎬',
    desc: '视频裁剪、翻转镜像、视频拆分、视频截图、视频合并、去除边框、黑屏音频视频、视频配音频、提取硬字幕、语音识别字幕、歌词对齐字幕等',
    tools: []
  }
];
