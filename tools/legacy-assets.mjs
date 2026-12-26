import { join } from 'node:path'
export function legacyAssets(base) {
  const muse = join(base, '资料交接/Muse/解压资料')
  const brand = join(muse, '第一包-MoliCat品牌资产')
  const history = join(muse, '第二包-MoliCat历史作品与脚本')
  const assets = [
    [
      'logo',
      '品牌头像 V6',
      '独立品牌物料',
      'image',
      join(brand, '02-Logo-v6与猫咪表情/molicat-logo-final-1x1.svg'),
    ],
    [
      'master',
      '茉莉与桌边猫',
      '唯一外观母版 · AI.png',
      'image',
      join(brand, '01-原始参考图/AI.png'),
    ],
    ['cover', '封面示例', '历史排版参考', 'image', join(brand, '03-封面模板/cover_9x16.png')],
    [
      'voice',
      '女声样例',
      '仅供试听',
      'audio',
      join(brand, '05-配音样例/数字人女声-豆包第01镜.mp3'),
    ],
    [
      'flash',
      '国产大模型价格战',
      '历史成片',
      'video',
      join(history, 'flash-price-war/final/flash-price-war-final-1080x1920.mp4'),
    ],
    [
      'director',
      'OpenDirector',
      '演示参考素材',
      'video',
      join(history, '02-期数/ep05-opendirector/成片/opendirector-ep5-final-nosub.mp4'),
    ],
    ['guide', '茉莉与创作规范', '现行创作要求', 'doc', join(base, '茉莉与创作规范核对.md')],
    [
      'lessons',
      '数字人口播与制作源码复盘',
      '历史工艺与返工点',
      'doc',
      join(base, '数字人口播与制作源码复盘.md'),
    ],
    [
      'access',
      '茉莉口播接入说明',
      '接入记录 · 使用前核对授权',
      'doc',
      join(base, 'OpenTV/茉莉口播接入说明.md'),
    ],
  ]
  return assets
}
