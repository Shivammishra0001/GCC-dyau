import { motion, useReducedMotion, useScroll, useTransform } from 'motion/react'
import { useRef } from 'react'
import { preload } from 'react-dom'
import { useOverlayHeader } from '../../components/layout/PageChrome'
import { easeOut } from '../../components/motion/motion-config'
import { Button } from '../../components/ui/Button'
import { hero, heroImages } from '../../content/homepage'
import { useSiteFacts } from '../../services/siteSettings'
import { track } from '../../services/analytics'

const item = {
  hidden: { opacity: 0, y: 22 },
  visible: (i: number) => ({ opacity: 1, y: 0, transition: { duration: 0.75, ease: easeOut, delay: 0.1 + i * 0.11 } }),
}

/**
 * Section 01 — full-screen cinematic hero.
 * Image is kept bright and natural: a light gradient only behind the copy (left) and a soft base
 * gradient for the CTAs; the architectural subject on the right stays uncovered.
 */
export function HeroSection() {
  useOverlayHeader()
  const ref = useRef<HTMLElement>(null)
  const reduce = useReducedMotion()
  const image = heroImages[hero.image]
  const facts = useSiteFacts()
  const eyebrow = facts.hero.eyebrow || hero.eyebrow
  const headingLines = facts.hero.headline ? [facts.hero.headline] : hero.headingLines
  const body = facts.hero.body || hero.body
  preload(image.src, { as: 'image', fetchPriority: 'high', imageSrcSet: image.srcSet, imageSizes: '100vw' })

  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end start'] })
  const imgY = useTransform(scrollYProgress, [0, 1], ['0%', '14%'])
  const imgScale = useTransform(scrollYProgress, [0, 1], [1, 1.08])
  const copyY = useTransform(scrollYProgress, [0, 1], ['0%', '26%'])
  const copyOpacity = useTransform(scrollYProgress, [0, 0.55], [1, 0])

  return (
    <section ref={ref} className="relative isolate flex min-h-[100svh] items-end overflow-hidden bg-sand text-white" aria-labelledby="hero-heading">
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        <motion.img
          src={image.src}
          srcSet={image.srcSet}
          sizes="100vw"
          alt=""
          width={image.width}
          height={image.height}
          fetchPriority="high"
          decoding="sync"
          className="h-full w-full object-cover will-change-transform"
          style={reduce ? { objectPosition: image.objectPosition } : { objectPosition: image.objectPosition, y: imgY, scale: imgScale }}
          initial={reduce ? false : { scale: 1.05, opacity: 0.7 }}
          animate={reduce ? undefined : { scale: 1, opacity: 1 }}
          transition={{ duration: 1.4, ease: easeOut }}
        />
      </div>
      {/* Image fade: soft overall dusk tint, deeper at the base, plus the left-weighted copy gradient */}
      <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(8,6,6,0.18)_0%,rgba(8,6,6,0.22)_45%,rgba(8,6,6,0.62)_100%)]" aria-hidden="true" />
      <div className="absolute inset-y-0 left-0 w-full bg-[linear-gradient(90deg,rgba(8,6,6,0.6)_0%,rgba(8,6,6,0.4)_40%,rgba(8,6,6,0.1)_80%,rgba(8,6,6,0)_100%)] lg:w-[72%] lg:bg-[linear-gradient(90deg,rgba(8,6,6,0.48)_0%,rgba(8,6,6,0.28)_26%,rgba(8,6,6,0)_52%)]" aria-hidden="true" />
      {/* fade into the next (white) section */}
      <div className="absolute inset-x-0 bottom-0 h-24 bg-[linear-gradient(180deg,rgba(255,255,255,0)_10%,rgba(255,255,255,0.18)_100%)]" aria-hidden="true" />

      <motion.div className="relative w-full px-[clamp(1rem,4vw,4.5rem)] pt-[calc(var(--header-h)+3rem)] pb-14 md:pb-20" style={reduce ? undefined : { y: copyY, opacity: copyOpacity }}>
        <div className="max-w-2xl">
          <motion.p className="eyebrow eyebrow-rule text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]" custom={0} variants={item} initial={reduce ? false : 'hidden'} animate="visible">
            {eyebrow}
          </motion.p>
          <motion.h1 id="hero-heading" className="display-xl mt-5 text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.7),0_2px_14px_rgba(0,0,0,0.45)]" custom={1} variants={item} initial={reduce ? false : 'hidden'} animate="visible">
            {headingLines.map((line, i) => (
              <span key={line} className={i === headingLines.length - 1 ? 'italic' : 'block'}>
                {line}{' '}
              </span>
            ))}
          </motion.h1>
          <motion.p className="lede mt-6 max-w-xl font-medium text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.75),0_2px_10px_rgba(0,0,0,0.5)]" custom={2} variants={item} initial={reduce ? false : 'hidden'} animate="visible">
            {body}
          </motion.p>
          <motion.div className="mt-8 flex flex-wrap gap-3" custom={3} variants={item} initial={reduce ? false : 'hidden'} animate="visible">
            <Button to={hero.primaryCta.to} size="lg" arrow onClick={() => track('hire_talent_click', { meta: { source: 'hero' } })}>
              {hero.primaryCta.label}
            </Button>
            <Button to={hero.secondaryCta.to} size="lg" variant="outline-light" arrow>
              {hero.secondaryCta.label}
            </Button>
          </motion.div>
        </div>
      </motion.div>

     
    </section>
  )
}
