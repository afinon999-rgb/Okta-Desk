# Generate a disposable XCTest project from the two Swift files in this directory.
require 'fileutils'
require 'xcodeproj'

directory = File.expand_path(ARGV.fetch(0))
FileUtils.mkdir_p(directory)
project = Xcodeproj::Project.new(File.join(directory, 'Keyboard.xcodeproj'))
host = project.new_target(:application, 'KeyboardFixture', :ios, '17.0')
tests = project.new_target(:ui_test_bundle, 'KeyboardTests', :ios, '17.0')
tests.add_dependency(host)

[[host, 'OpenRegistration.swift'], [tests, 'KeyboardTests.swift']].each do |target, file|
  FileUtils.cp(File.join(__dir__, file), directory)
  target.source_build_phase.add_file_reference(project.main_group.new_file(file))
  target.build_configurations.each do |config|
    config.build_settings.merge!({
      'GENERATE_INFOPLIST_FILE' => 'YES', 'PRODUCT_BUNDLE_IDENTIFIER' => "ru.oktabrew.qa.#{target.name.downcase}",
      'SWIFT_VERSION' => '5.0', 'TARGETED_DEVICE_FAMILY' => '1,2'
    })
    config.build_settings['TEST_TARGET_NAME'] = host.name if target == tests
  end
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(host)
scheme.add_test_target(tests)
scheme.set_launch_target(host)
scheme.save_as(project.path, 'Keyboard', true)
