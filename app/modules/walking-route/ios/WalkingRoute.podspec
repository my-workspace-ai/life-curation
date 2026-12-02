Pod::Spec.new do |s|
  s.name           = 'WalkingRoute'
  s.version        = '1.0.0'
  s.summary        = 'MapKit 도보 경로'
  s.description    = 'MKDirections 도보 경로를 JS에 돌려주는 로컬 모듈'
  s.license        = 'UNLICENSED'
  s.author         = 'life-curation'
  s.homepage       = 'https://github.com/my-workspace-ai/life-curation'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'MapKit'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
